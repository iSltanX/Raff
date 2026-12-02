// «الرفوف» (المرحلة ١٢، بقية م-ر٣). اختار سلطان الشكل ب في مهام الاستعمال:
// الرفوف أسفل اللوحة، على أن يُحسَّن شكلها ومكانها. ثم رسمها ملفّاتٍ تبرز من
// كلٍّ منها ورقة عليها ما فيه، «بس يبي لها تصغير»، و«خذ الفكرة وطورها»
// (2026-12-02). فصارت شريطًا فوق الذيل، فيه ملفّ لكل رفّ. وما يثبته هذا الملف:
//   - الملفّات من `get_racks` (المرحلة ٩)، واختصاراتها من `settings.racks`.
//   - الورقة تعرض أول المحتوى، والرابط بنطاقه، والفارغ «فارغ». ووجه الملفّ
//     اسم الرفّ واختصاره.
//   - علاج تعثّر المهمة ٣ (ت١١٢): وصفّ محدّد، يعرض كل ملفّ اختصار الوضع عليه،
//     لا اختصار اللصق.
//   - اختصار النسخ إلى رفّ، والصف محدّد في اللوحة، يضع الصف عليه
//     (`put_on_rack`)، من المفتاح نفسه أو من `raff://rack-shortcut` حين يأخذه Rust (المرحلة ١١).
//   - النقر يلصق من الرفّ، واختصار اللصق كذلك، عبر المحرّك (المرحلة ١١).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, mountPanel, sampleItem, selectRowByKeyboard, wait } from './helpers/panel-harness.mjs';

const SHORTCUTS = Array.from({ length: 9 }, (_, i) => ({
  copy: `ctrl+alt+shift+${i + 1}`,
  paste: `ctrl+alt+${i + 1}`,
}));

const SETTINGS = {
  hotkey: 'shift+super+v',
  captureEnabled: true,
  learningEnabled: true,
  retentionDays: 0,
  racks: { enabled: true, count: 3, shortcuts: SHORTCUTS, restoreClipboard: true, noRestoreApps: [] },
};

const IBAN = 'رقم الحوالة: SA03 8000 0000 6080 1016 7519';

const RACKS = {
  enabled: true,
  racks: [
    { n: 1, item: { type: 'text', text: IBAN, sourceApp: 'Notes', placedAt: Date.now(), hasImage: false } },
    {
      n: 2,
      item: {
        type: 'link',
        text: 'https://www.github.com/iSltanX/Raff/releases',
        sourceApp: 'Safari',
        placedAt: Date.now(),
        hasImage: false,
      },
    },
    { n: 3, item: null },
  ],
};

test('panel: the racks sit above the footer, and take a row from history', async (t) => {
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [sampleItem('a', { text: 'توقيع البريد الرسمي' }), sampleItem('b')],
    settings: structuredClone(SETTINGS),
    axTrusted: true,
    captureAlive: true,
  });
  fake.respond('get_racks', () => structuredClone(RACKS));
  const win = dom.window;
  const doc = win.document;
  const key = (init) =>
    win.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const rail = () => doc.getElementById('rack-rail');
  const chips = () => [...rail().querySelectorAll('.rack-chip')];
  const chip = (n) => rail().querySelector(`.rack-chip[data-n="${n}"]`);
  const toast = () => doc.getElementById('toast-message').textContent;
  fake.emit('panel://shown');
  await flush(10);

  await t.test('three folders in a band above the footer; the mark stays', () => {
    assert.ok(rail(), 'the rail is in the panel');
    const shelf = doc.getElementById('rack-shelf');
    assert.equal(rail().closest('#rack-shelf'), shelf);
    assert.equal(shelf.hidden, false);
    assert.equal(shelf.nextElementSibling?.classList.contains('panel-footer'), true, 'right above the footer');
    assert.equal(rail().hidden, false);
    assert.equal(rail().getAttribute('role'), 'group');
    assert.equal(rail().getAttribute('aria-label'), 'الرفوف');
    assert.deepEqual(chips().map((el) => el.dataset.n), ['1', '2', '3']);
    assert.ok(chips().every((el) => el.tagName === 'BUTTON' && el.type === 'button'));
    assert.equal(doc.querySelector('.footer-mark').hidden, false, 'the footer keeps its mark');
    assert.equal(doc.getElementById('panel').classList.contains('has-racks'), true, 'toasts rise above the band');
  });

  await t.test('a folder: what it holds on its sheet, its name and key on its front', () => {
    assert.equal(chip(1).querySelector('.rack-name').textContent, 'الرفّ ١');
    assert.equal(chip(1).querySelector('.rack-key').textContent, '⌃⌥1', 'a full rack shows its paste');
    assert.equal(chip(1).querySelector('.rack-key').dir, 'ltr', 'keys are Latin, isolated');
    // Cut in the text, at its end: the start of the IBAN stays beside its words.
    assert.equal(chip(1).querySelector('.rack-text').textContent, 'رقم الحوالة: SA03…');
    assert.match(chip(1).querySelector('.sr-only').textContent, /SA03 8000 0000 6080 1016 7519/u, 'all of it in the name');
    assert.ok(chip(1).querySelector('.rack-kind .icon'), 'the kind’s icon');
    // A link is known by its domain, as in the row — not by «https://».
    assert.equal(chip(2).querySelector('.rack-text').textContent, 'github.com');
    assert.equal(chip(2).querySelector('.rack-text').dir, 'ltr');
    assert.equal(chip(3).classList.contains('is-empty'), true);
    assert.equal(chip(3).querySelector('.rack-text').textContent, 'اسحب عنصرًا هنا', 'his drawing’s words');
    assert.equal(chip(3).querySelector('.rack-key').textContent, '⌃⌥⇧3', 'an empty rack shows how to fill it');
    assert.equal(chip(3).querySelector('.rack-kind').classList.contains('is-empty'), true);
  });

  await t.test('its name says the rack and what it holds; its shortcut is the paste', () => {
    assert.match(chip(1).querySelector('.sr-only').textContent, /^الصق من الرفّ ١/u);
    assert.equal(chip(1).getAttribute('aria-keyshortcuts'), 'Control+Alt+1');
    assert.match(chip(1).title, /الصق: ⌃⌥1/u);
    assert.match(chip(3).querySelector('.sr-only').textContent, /^الرفّ ٣ فارغ/u);
    assert.match(chip(3).title, /انسخ إليه: ⌃⌥⇧3/u);
  });

  await t.test('with a row selected, a chip shows the shortcut that puts it there (ت١١٢)', () => {
    selectRowByKeyboard(dom, 'a');
    assert.equal(chip(2).classList.contains('is-target'), true);
    assert.equal(chip(2).querySelector('.rack-key').textContent, '⌃⌥⇧2');
    assert.match(chip(2).title, /ضع المحدَّد مكانه: ⌃⌥⇧2/u);
    assert.match(chip(3).title, /ضع المحدَّد عليه: ⌃⌥⇧3/u);
  });

  await t.test('the copy shortcut puts the selected row on the rack, once however long it is held', async () => {
    const before = fake.invokeCount('put_on_rack');
    const gets = fake.invokeCount('get_racks');
    key({ key: '3', code: 'Digit3', ctrlKey: true, altKey: true, shiftKey: true });
    key({ key: '3', code: 'Digit3', ctrlKey: true, altKey: true, shiftKey: true, repeat: true });
    await flush(10);
    assert.equal(fake.invokeCount('put_on_rack'), before + 1);
    assert.deepEqual(fake.invocationArgs('put_on_rack').at(-1), { n: 3, id: 'a' });
    assert.equal(toast(), 'على الرفّ ٣');
    assert.ok(fake.invokeCount('get_racks') > gets, 'what changed is read again');
    assert.equal(fake.invokeCount('paste_item'), 0, 'nothing pasted');
  });

  await t.test('Rust’s word for the same key does the same (`raff://rack-shortcut`, phase 11’s own)', async () => {
    const before = fake.invokeCount('put_on_rack');
    fake.emit('raff://rack-shortcut', { kind: 'copy', n: 1 });
    await flush(10);
    assert.equal(fake.invokeCount('put_on_rack'), before + 1);
    assert.deepEqual(fake.invocationArgs('put_on_rack').at(-1), { n: 1, id: 'a' });
  });

  await t.test('without a selected row it puts nothing, and says what to do', async () => {
    fake.emit('panel://shown');
    await flush(10);
    const before = fake.invokeCount('put_on_rack');
    key({ key: '2', code: 'Digit2', ctrlKey: true, altKey: true, shiftKey: true });
    await flush(6);
    assert.equal(fake.invokeCount('put_on_rack'), before);
    assert.match(toast(), /اختر صفًّا/u);
    assert.equal(chip(2).classList.contains('is-target'), false, 'no target without a selection');
    assert.equal(chip(2).querySelector('.rack-key').textContent, '⌃⌥2', 'back to the paste');
  });

  await t.test('a refused put is worded, never shown raw', async () => {
    selectRowByKeyboard(dom, 'b');
    fake.failCommand('put_on_rack', 'raff/racks-off');
    key({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true, shiftKey: true });
    await flush(6);
    assert.match(toast(), /الرفوف معطّلة/u);
    assert.doesNotMatch(toast(), /raff\//u);
  });

  await t.test('a click on an empty chip pastes nothing, and teaches the shortcut', async () => {
    fake.emit('panel://shown');
    await flush(10);
    click(dom, chip(3));
    await flush(6);
    assert.match(toast(), /الرفّ ٣ فارغ/u);
    assert.match(toast(), /⌃⌥⇧3/u);
    assert.equal(fake.invokeCount('paste_item'), 0);
  });

  await t.test('before the engine is merged, a click says so and calls nothing', async () => {
    const before = fake.invokeCount('paste_from_rack');
    click(dom, chip(1));
    await flush(6);
    assert.match(toast(), /لم يُفعَّل بعد/u);
    assert.equal(fake.invokeCount('paste_from_rack'), before);
  });

  await t.test('a click on a chip pastes from it through the engine; ⌥ pastes plain', async () => {
    // المرحلة ١١ تضيف `pasteFromRack` إلى store.js مع أمرها. هنا يُركَّب كما
    // سيكون، فتُختبر اللوحة على عقده (ملاحظة phase12-engine-contract.md).
    const { api } = await import('../src/js/store.js');
    api.pasteFromRack = (n, plain = false) => win.__TAURI__.core.invoke('paste_from_rack', { n, plain });
    fake.respond('paste_from_rack', () => true);
    click(dom, chip(2));
    await flush(6);
    assert.deepEqual(fake.invocationArgs('paste_from_rack').at(-1), { n: 2, plain: false });
    await wait(10);
    click(dom, chip(1), { altKey: true });
    await flush(6);
    assert.deepEqual(fake.invocationArgs('paste_from_rack').at(-1), { n: 1, plain: true });
    // The paste shortcut too, and Rust's word for it.
    key({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true });
    await flush(6);
    assert.deepEqual(fake.invocationArgs('paste_from_rack').at(-1), { n: 1, plain: false });
    const count = fake.invokeCount('paste_from_rack');
    fake.emit('raff://rack-shortcut', { kind: 'paste', n: 2 });
    await flush(6);
    assert.equal(fake.invokeCount('paste_from_rack'), count + 1);
  });

  await t.test('the engine’s refusals are worded', async () => {
    fake.respond('paste_from_rack', () => Promise.reject('raff/rack-empty'));
    click(dom, chip(1));
    await flush(6);
    assert.match(toast(), /الرفّ ١ فارغ/u);
  });

  // As phase 11 answers (`5940967`): `false` when there is no app to paste
  // into; a paste that fails after the panel went is the HUD's to say.
  await t.test('no app to paste into is said; a failure after the panel went is the HUD’s', async () => {
    fake.respond('paste_from_rack', () => false);
    click(dom, chip(1));
    await flush(6);
    assert.match(toast(), /لم يُلصق من الرفّ ١/u);
    assert.match(toast(), /لا تطبيق/u);
    for (const code of ['raff/paste-failed', 'raff/clipboard-off']) {
      fake.emit('panel://shown');
      await flush(10);
      const said = toast();
      const shown = doc.getElementById('toast').hidden;
      fake.respond('paste_from_rack', () => Promise.reject(code));
      click(dom, chip(2));
      await flush(6);
      assert.equal(doc.getElementById('toast').hidden === shown && toast() === said, true, `${code}: not said twice`);
    }
  });

  await t.test('a shortcut of one’s own works in the panel, before the panel’s own key', async () => {
    const own = structuredClone(SETTINGS);
    own.racks.shortcuts[0] = { copy: 'ctrl+alt+shift+1', paste: 'super+y' };
    fake.setState({ ...fake.getState(), settings: own });
    fake.respond('paste_from_rack', () => true);
    fake.emit('raff://changed');
    await flush(10);
    assert.equal(chip(1).getAttribute('aria-keyshortcuts'), 'Meta+Y');
    const count = fake.invokeCount('paste_from_rack');
    key({ key: 'y', code: 'KeyY', metaKey: true });
    await flush(6);
    assert.equal(fake.invokeCount('paste_from_rack'), count + 1, '⌘Y is the rack’s here, as Rust would take it');
    assert.equal(doc.getElementById('preview').hidden, true, 'not the preview');
  });

  await t.test('the search hint tells the screen reader how a row goes on a rack', () => {
    assert.match(doc.getElementById('search-hint').textContent, /رفّ/u);
  });

  await t.test('with a row selected, a chip’s name says its put shortcut too', () => {
    selectRowByKeyboard(dom, 'a');
    assert.match(chip(2).querySelector('.sr-only').textContent, /ضع المحدَّد مكانه بـ ⌃⌥⇧2/u);
    assert.match(chip(3).querySelector('.sr-only').textContent, /ضع المحدَّد عليه بـ ⌃⌥⇧3/u);
  });

  await t.test('one paste at a time, the history’s and the racks’ together (DS-001)', async () => {
    let release;
    fake.respond('paste_item', () => new Promise((resolve) => (release = resolve)));
    fake.respond('paste_from_rack', () => true);
    selectRowByKeyboard(dom, 'a');
    key({ key: 'Enter' });
    await flush(4);
    const racksBefore = fake.invokeCount('paste_from_rack');
    click(dom, chip(2));
    await flush(4);
    assert.equal(fake.invokeCount('paste_from_rack'), racksBefore, 'not while the row’s paste is under way');
    release(true);
    await flush(6);
    // And the other way round.
    fake.respond('paste_from_rack', () => new Promise((resolve) => (release = resolve)));
    click(dom, chip(2));
    await flush(4);
    const rowsBefore = fake.invokeCount('paste_item');
    selectRowByKeyboard(dom, 'b');
    key({ key: 'Enter' });
    await flush(4);
    assert.equal(fake.invokeCount('paste_item'), rowsBefore, 'not while the rack’s paste is under way');
    release(true);
    await flush(6);
    fake.respond('paste_from_rack', () => true);
  });

  await t.test('a row the search hid is not put on a rack', async () => {
    fake.emit('panel://shown');
    await flush(10);
    selectRowByKeyboard(dom, 'a');
    const search = doc.getElementById('search');
    search.value = 'item b';
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
    await flush(6);
    const putsOfA = () => fake.invocationArgs('put_on_rack').filter((args) => args.id === 'a').length;
    const before = putsOfA();
    key({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true, shiftKey: true });
    await flush(6);
    assert.equal(putsOfA(), before, 'never the hidden row');
  });

  await t.test('Rust’s word: ignored while hidden, unknown or repeated', async () => {
    fake.emit('panel://shown');
    await flush(10);
    const count = () => fake.invokeCount('paste_from_rack');
    fake.emit('panel://hidden');
    let before = count();
    fake.emit('raff://rack-shortcut', { kind: 'paste', n: 2 });
    await flush(6);
    assert.equal(count(), before, 'not while hidden');
    fake.emit('panel://shown');
    await flush(10);
    before = count();
    fake.emit('raff://rack-shortcut', { kind: 'paste', n: 7 });
    fake.emit('raff://rack-shortcut', { kind: 'cut', n: 2 });
    await flush(6);
    assert.equal(count(), before, 'no such rack, no such deed');
    fake.emit('raff://rack-shortcut', { kind: 'paste', n: 2 });
    await flush(6);
    fake.emit('raff://rack-shortcut', { kind: 'paste', n: 2 });
    await flush(6);
    assert.equal(count(), before + 1, 'a held key is one press');
  });

  await t.test('a legend with no room left keeps the way out of a search', async () => {
    const legend = doc.getElementById('footer-hint');
    const shownHints = () => [...legend.children].filter((hint) => !hint.hidden);
    // jsdom lays nothing out: two hints' room, ninety each.
    Object.defineProperty(legend, 'clientWidth', { configurable: true, get: () => 180 });
    Object.defineProperty(legend, 'scrollWidth', { configurable: true, get: () => shownHints().length * 90 });
    fake.emit('panel://shown');
    await flush(10);
    const search = doc.getElementById('search');
    search.value = 'item';
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
    await flush(6);
    selectRowByKeyboard(dom, 'b');
    const kept = shownHints().map((hint) => hint.querySelector('kbd').textContent);
    assert.equal(kept.length, 2, 'whole hints, as many as fit');
    assert.ok(kept.includes('Esc'), `Esc stays in a search: ${kept}`);
    delete legend.clientWidth;
    delete legend.scrollWidth;
  });
});

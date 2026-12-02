// حالات الرفوف فوق الذيل (المرحلة ١٢): الإيقاف، والإذن المرفوض، والرفوف
// المعطّلة، وتعذّر قراءتها، وأكثر من ثلاثة.
//   - الإيقاف والالتقاط المعطّل يمنعان النسخ إلى الرفوف من التطبيقات، ويبقى
//     وضع صفّ من السجل عليها واللصق منها (ت١٠٧). فالملفّ الفارغ يقول ذلك.
//   - اللصق من رفّ يحتاج إذن تسهيل الوصول (ت١١١)، ووضع صفّ عليه لا يحتاجه.
//   - الرفوف المعطّلة لا تُرسم، ولا شريطها.
//   - `get_racks` الذي يتعذّر لا يُسقط اللوحة.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, mountPanel, rowIds, sampleItem, selectRowByKeyboard } from './helpers/panel-harness.mjs';

const SHORTCUTS = Array.from({ length: 9 }, (_, i) => ({
  copy: `ctrl+alt+shift+${i + 1}`,
  paste: `ctrl+alt+${i + 1}`,
}));
const settings = (racks = {}) => ({
  hotkey: 'shift+super+v',
  captureEnabled: true,
  learningEnabled: true,
  retentionDays: 0,
  racks: { enabled: true, count: 3, shortcuts: SHORTCUTS, restoreClipboard: true, noRestoreApps: [], ...racks },
});
const filled = (n) => ({ n, item: { type: 'text', text: `محتوى ${n}`, sourceApp: 'Notes', placedAt: 1, hasImage: false } });

test('panel: the racks’ states', async (t) => {
  let racks = { enabled: true, racks: [filled(1), { n: 2, item: null }, { n: 3, item: null }] };
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [sampleItem('a'), sampleItem('b')],
    settings: settings(),
    axTrusted: true,
    captureAlive: true,
    capturePause: { kind: 'timed', minutesLeft: 12 },
  });
  fake.respond('get_racks', () => structuredClone(racks));
  const win = dom.window;
  const doc = win.document;
  const key = (init) =>
    win.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const rail = () => doc.getElementById('rack-rail');
  const chip = (n) => rail().querySelector(`.rack-chip[data-n="${n}"]`);
  const toast = () => doc.getElementById('toast-message').textContent;
  const reload = async (patch) => {
    fake.setState({ ...fake.getState(), ...patch });
    fake.emit('raff://changed');
    await flush(12);
  };
  fake.emit('panel://shown');
  await flush(12);

  await t.test('paused: an empty rack says nothing is copied to it, and a row still goes on it (ت١٠٧)', async () => {
    assert.equal(rail().dataset.capture, 'paused');
    assert.match(chip(2).title, /الالتقاط موقوف/u);
    assert.match(chip(2).querySelector('.sr-only').textContent, /الالتقاط موقوف/u);
    selectRowByKeyboard(dom, 'a');
    key({ key: '2', code: 'Digit2', ctrlKey: true, altKey: true, shiftKey: true });
    await flush(8);
    assert.deepEqual(fake.invocationArgs('put_on_rack').at(-1), { n: 2, id: 'a' }, 'putting from history reads no clipboard');
  });

  await t.test('capture off says the same', async () => {
    await reload({ capturePause: { kind: 'off' }, settings: { ...settings(), captureEnabled: false } });
    assert.equal(rail().dataset.capture, 'off');
    assert.match(chip(3).title, /الالتقاط معطّل/u);
    await reload({ settings: settings() });
    assert.equal(rail().dataset.capture, undefined, 'capturing: nothing to say');
    assert.doesNotMatch(chip(3).title, /الالتقاط/u);
  });

  await t.test('without Accessibility: the rail says so, a paste is not tried, and a row still goes on', async () => {
    const { api } = await import('../src/js/store.js');
    api.pasteFromRack = (n, plain = false) => win.__TAURI__.core.invoke('paste_from_rack', { n, plain });
    fake.respond('paste_from_rack', () => true);
    await reload({ axTrusted: false });
    const access = rail().querySelector('.rack-access');
    assert.ok(access && !access.hidden, 'a sign at the rail');
    assert.match(access.getAttribute('aria-label'), /تسهيل الوصول/u);
    click(dom, chip(1));
    await flush(6);
    assert.equal(fake.invokeCount('paste_from_rack'), 0, 'not tried');
    assert.match(toast(), /تسهيل الوصول/u);
    assert.equal(doc.getElementById('toast-action').hidden, false, 'with the way to grant it');
    click(dom, access);
    await flush(4);
    assert.ok(fake.invokeCount('open_accessibility_settings') >= 1);
    selectRowByKeyboard(dom, 'b');
    key({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true, shiftKey: true });
    await flush(8);
    assert.deepEqual(fake.invocationArgs('put_on_rack').at(-1), { n: 1, id: 'b' });
    await reload({ axTrusted: true });
    assert.equal(rail().querySelector('.rack-access')?.hidden ?? true, true, 'gone once granted');
  });

  await t.test('more than three: numbers on the fronts, the content in their names', async () => {
    racks = {
      enabled: true,
      racks: [filled(1), filled(2), { n: 3, item: null }, filled(4), { n: 5, item: null }],
    };
    await reload({ settings: settings({ count: 5 }) });
    assert.equal(rail().querySelectorAll('.rack-chip').length, 5);
    assert.equal(rail().classList.contains('is-compact'), true);
    assert.match(chip(4).querySelector('.sr-only').textContent, /محتوى ٤|محتوى 4/u);
    assert.equal(chip(4).querySelector('.rack-name').textContent, '٤', 'the number alone');
  });

  await t.test('racks off: no band, the shortcuts do nothing', async () => {
    racks = { enabled: false, racks: [] };
    await reload({ settings: settings({ enabled: false }) });
    assert.equal(rail().hidden, true);
    assert.equal(doc.getElementById('rack-shelf').hidden, true, 'no band');
    assert.equal(doc.getElementById('panel').classList.contains('has-racks'), false);
    assert.equal(doc.querySelector('.footer-mark').hidden, false);
    selectRowByKeyboard(dom, 'a');
    const before = fake.invokeCount('put_on_rack');
    key({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true, shiftKey: true });
    await flush(6);
    assert.equal(fake.invokeCount('put_on_rack'), before);
  });

  await t.test('racks that cannot be read leave the panel as it was', async () => {
    racks = { enabled: true, racks: [filled(1), { n: 2, item: null }, { n: 3, item: null }] };
    await reload({ settings: settings() });
    assert.equal(rail().hidden, false);
    fake.failCommand('get_racks', 'IPC unavailable');
    await reload({});
    assert.deepEqual(rowIds(dom), ['a', 'b'], 'the list stands');
    assert.equal(doc.getElementById('list').textContent.includes('تعذّر'), false);
    assert.equal(rail().hidden, true, 'no chips with nothing known about them');
    assert.equal(doc.querySelector('.footer-mark').hidden, false);
  });
});

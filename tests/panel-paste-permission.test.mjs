// «يحتاج إذن اللصق» في اللوحة (ت٩٥، المرحلة ١٢). حين يسأل macOS قبل كل
// قراءة للحافظة أو يرفضها، لا يحفظ رفّ شيئًا (المرحلة ٤، `PASTE_PERMISSION`)،
// وتصل الحالة في `pastePermissionNeeded` (المرحلة ٩). فاللوحة تقولها في شريط
// الالتقاط، بنبرة تحذير، بعد «الالتقاط معطّل» وقبل الإيقاف المؤقت، وزرّها
// «فتح الإعدادات». والنص من `results/phase-4.md`.
//
// ومعها لاحقة «(التعلّم)» في المعاينة: كانت تحيل إلى تبويب يزول (ت١٠٨)،
// فالعدّادات تُقال وحدها.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, mountPanel, sampleItem } from './helpers/panel-harness.mjs';

const SETTINGS = {
  hotkey: 'shift+super+v',
  captureEnabled: true,
  learningEnabled: true,
  retentionDays: 0,
};
const TEXT = 'يحتاج رفّ إذن اللصق — لا يُحفظ ما تنسخه';

test('panel: «يحتاج إذن اللصق» in the capture strip', async (t) => {
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [sampleItem('a', { copyCount: 3, pasteCount: 1 })],
    settings: structuredClone(SETTINGS),
    axTrusted: true,
    captureAlive: true,
    capturePause: { kind: 'timed', minutesLeft: 5 },
    pastePermissionNeeded: true,
  });
  const doc = dom.window.document;
  const strip = doc.getElementById('capture-strip');
  const text = () => doc.getElementById('capture-strip-text').textContent;
  const reload = async (patch) => {
    fake.setState({ ...fake.getState(), ...patch });
    fake.emit('raff://changed');
    await flush(10);
  };
  fake.emit('panel://shown');
  await flush(10);

  await t.test('it outranks a pause, in the warning tone', () => {
    assert.equal(strip.hidden, false);
    assert.equal(text(), TEXT);
    assert.equal(strip.dataset.tone, 'warning');
    assert.equal(doc.getElementById('feedback-announcer').textContent, TEXT, 'said through the status region');
  });

  await t.test('its button opens Settings', async () => {
    const action = doc.getElementById('capture-strip-action');
    assert.equal(action.textContent, 'فتح الإعدادات');
    const before = fake.invokeCount('open_settings');
    click(dom, action);
    await flush(4);
    assert.equal(fake.invokeCount('open_settings'), before + 1);
  });

  await t.test('capture turned off outranks it', async () => {
    await reload({ settings: { ...SETTINGS, captureEnabled: false } });
    assert.match(text(), /الالتقاط معطّل/u);
    await reload({ settings: structuredClone(SETTINGS) });
    assert.equal(text(), TEXT);
  });

  await t.test('granted: the strip goes back to what else there is', async () => {
    await reload({ pastePermissionNeeded: false });
    assert.match(text(), /الالتقاط موقوف/u);
    await reload({ capturePause: { kind: 'off' } });
    assert.equal(strip.hidden, true);
  });

  await t.test('the preview says the counts without «(التعلّم)»', async () => {
    const win = dom.window;
    doc.getElementById('search').blur();
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
    await flush(10);
    const notes = doc.getElementById('preview-notes').textContent;
    assert.match(notes, /نُسخ ٣ مرات · لُصق مرة/u);
    assert.doesNotMatch(notes, /التعلّم/u);
  });
});

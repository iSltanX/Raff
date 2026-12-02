// تحذير اختصار اللوحة المحفوظ قبل أن يُرفض نوعه (ت٢٢ وت١١٧). ⌘C وأخواتها
// أوامر في كل التطبيقات، أما ⌘Space و⌘Tab فلـmacOS نفسه: Spotlight والتنقل بين
// التطبيقات. فلا يقول التحذير عنهما «من كل التطبيقات» (ضمّ الموجة ٤، ت١٣٠).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, mountPanel, sampleItem } from './helpers/panel-harness.mjs';

const SETTINGS = { captureEnabled: true, learningEnabled: true, retentionDays: 0 };

test('panel: the saved-shortcut warning names who loses the shortcut', async (t) => {
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [sampleItem('a')],
    settings: { ...SETTINGS, hotkey: 'super+c' },
    axTrusted: true,
    captureAlive: true,
  });
  const text = () => dom.window.document.getElementById('capture-strip-text').textContent;
  const withHotkey = async (hotkey) => {
    fake.setState({ ...fake.getState(), settings: { ...SETTINGS, hotkey } });
    fake.emit('raff://changed');
    await flush(10);
  };
  fake.emit('panel://shown');
  await flush(10);

  await t.test('a saved ⌘C takes the command from every app', () => {
    assert.match(text(), /يأخذ هذا الأمر من كل التطبيقات/u);
  });

  for (const hotkey of ['super+space', 'super+tab']) {
    await t.test(`a saved ${hotkey} takes it from macOS, not from every app`, async () => {
      await withHotkey(hotkey);
      assert.match(text(), /يأخذ هذا الأمر من macOS/u);
      assert.doesNotMatch(text(), /كل التطبيقات/u);
    });
  }
});

// «الرفّ المقفل» في اللوحة (المرحلة ١٣ب): ملفّه قفلٌ و«••••» و«مقفل» على وجهه،
// ولقارئ الشاشة «رفّ مقفل» لا النقاط ولا المحتوى، و«قُفل على جهاز آخر» يُقال
// قبل أن تتحرك اللوحة ومعه «أفرغ»، وإلغاء التأكيد يقوله الـHUD لا اللوحة.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, mountPanel, sampleItem } from './helpers/panel-harness.mjs';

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

const dots = () => ({ type: 'text', text: '••••', sourceApp: '', placedAt: Date.now(), hasImage: false });

const RACKS = {
  enabled: true,
  lockedAvailable: true,
  racks: [
    { n: 1, kind: 'locked', queued: 1, expiresAt: null, item: dots(), sealState: 'ok' },
    { n: 2, kind: 'locked', queued: 1, expiresAt: null, item: dots(), sealState: 'otherDevice' },
    { n: 3, kind: 'normal', queued: 1, expiresAt: null, item: { type: 'text', text: 'عادي', sourceApp: 'Notes', placedAt: Date.now(), hasImage: false }, sealState: null },
  ],
};

test('panel: a locked rack', async (t) => {
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [sampleItem('a', { text: 'توقيع' })],
    settings: structuredClone(SETTINGS),
    axTrusted: true,
    captureAlive: true,
  });
  fake.respond('get_racks', () => structuredClone(RACKS));
  const doc = dom.window.document;
  const rail = () => doc.getElementById('rack-rail');
  const chip = (n) => rail().querySelector(`.rack-chip[data-n="${n}"]`);
  const said = (n) => chip(n).querySelector('.sr-only').textContent;
  const toast = () => doc.getElementById('toast-message').textContent;
  fake.emit('panel://shown');
  await flush(10);

  await t.test('وجهه «مقفل» وقفل، وورقته «••••»', () => {
    assert.equal(chip(1).querySelector('.rack-tag').textContent, 'مقفل');
    assert.equal(chip(1).querySelector('.rack-text').textContent, '••••');
    assert.match(chip(1).querySelector('.rack-kind').dataset.kind, /lock\.svg/u);
  });

  await t.test('لقارئ الشاشة «رفّ مقفل»، لا النقاط ولا شيء مما عليه', () => {
    assert.equal(said(1), 'الرفّ ١، رفّ مقفل، الصق منه');
    assert.doesNotMatch(said(1), /•/u);
    assert.match(chip(1).title, /الرفّ ١: ••••/u);
    assert.match(chip(1).title, /رفّ مقفل/u);
  });

  await t.test('المقفول على جهاز آخر يقول ذلك', () => {
    assert.equal(chip(2).classList.contains('is-away'), true);
    assert.equal(said(2), 'الرفّ ٢، رفّ مقفل. قُفل هذا الرفّ على جهاز آخر، فلا يُفتح هنا.');
    assert.match(chip(2).title, /قُفل هذا الرفّ على جهاز آخر/u);
  });

  await t.test('لصقه يُرفض قبل أن تتحرك اللوحة، ومعه «أفرغ»', async () => {
    fake.failCommand('paste_from_rack', 'raff/locked-elsewhere');
    click(dom, chip(2));
    await flush(8);
    assert.equal(toast(), 'قُفل الرفّ ٢ على جهاز آخر، فلا يُفتح هنا.');
    const action = doc.getElementById('toast-action');
    assert.equal(action.hidden, false);
    assert.equal(action.textContent, 'أفرغ');
    action.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush(8);
    assert.deepEqual(fake.invocationArgs('clear_rack').at(-1), { n: 2 });
  });

  await t.test('إلغاء التأكيد يقوله الـHUD: اللوحة لا تقول شيئًا', async () => {
    const before = toast();
    fake.failCommand('paste_from_rack', 'raff/locked-cancelled');
    click(dom, chip(1));
    await flush(8);
    assert.equal(toast(), before, 'no new toast');
    assert.doesNotMatch(toast(), /raff\//u);
  });
});

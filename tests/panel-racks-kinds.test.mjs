// «الرفوف» في اللوحة (المرحلة ١٣): ملفّ الطابور يحمل عدده على وجهه، وملفّ
// المؤقت كلمة «مؤقت»، واسم الملفّ لقارئ الشاشة يذكر ذلك، ورسالة
// `raff/queue-full` بكلماتها لا بنصّها الخام.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, mountPanel, sampleItem, selectRowByKeyboard } from './helpers/panel-harness.mjs';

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

const held = (text) => ({ type: 'text', text, sourceApp: 'Notes', placedAt: Date.now(), hasImage: false });

const RACKS = {
  enabled: true,
  racks: [
    { n: 1, kind: 'normal', queued: 1, expiresAt: null, item: held('عادي') },
    { n: 2, kind: 'queue', queued: 3, expiresAt: null, item: held('أول الطابور') },
    { n: 3, kind: 'temporary', queued: 1, expiresAt: Date.now() + 60_000, item: held('سر مؤقت') },
  ],
};
const EMPTY_QUEUE = { n: 4, kind: 'queue', queued: 0, expiresAt: null, item: null };

test('panel: racks of kinds', async (t) => {
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [sampleItem('a', { text: 'توقيع' })],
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
  const chip = (n) => rail().querySelector(`.rack-chip[data-n="${n}"]`);
  const tag = (n) => chip(n).querySelector('.rack-tag');
  const said = (n) => chip(n).querySelector('.sr-only').textContent;
  const toast = () => doc.getElementById('toast-message').textContent;
  fake.emit('panel://shown');
  await flush(10);

  await t.test('الطابور: عدده على وجهه «طابور ٣»', () => {
    assert.equal(tag(2).textContent, 'طابور ٣');
    assert.ok(tag(2).closest('.rack-front'), 'on the folder’s front');
  });

  await t.test('المؤقت: «مؤقت»؛ والعادي بلا وسم', () => {
    assert.equal(tag(3).textContent, 'مؤقت');
    assert.equal(tag(1).hidden, true);
    assert.equal(tag(1).textContent, '');
  });

  await t.test('اسم الملفّ لقارئ الشاشة يذكر النوع', () => {
    assert.match(said(2), /^الرفّ ٢، طابور فيه ٣، /u);
    assert.match(said(2), /أول الطابور/u);
    assert.match(said(3), /^الرفّ ٣، مؤقت، /u);
    assert.match(said(3), /سر مؤقت/u);
    assert.match(said(1), /^الصق من الرفّ ١/u, 'a normal rack’s name is as it was');
    assert.match(chip(2).title, /طابور فيه ٣/u);
    assert.match(chip(3).title, /مؤقت/u);
  });

  await t.test('الوسم مسطّح: بلا ظلّ ولا لون جديد', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../src/panel.css', import.meta.url), 'utf8');
    const block = css.match(/\.rack-tag\s*\{[^}]*\}/u)?.[0] ?? '';
    assert.ok(block, '.rack-tag is styled');
    assert.doesNotMatch(block, /shadow|#[0-9a-f]{3,6}\b|rgb|gradient/iu);
  });

  // RA-004: the word, the icon and the key left the name no room («ال…»).
  await t.test('مع الوسم: الرقم وحده على الوجه، ولا أيقونة، والوسم 12', async () => {
    const name = (n) => chip(n).querySelector('.rack-name').textContent;
    assert.equal(name(2), '٢');
    assert.equal(name(3), '٣');
    assert.equal(name(1), 'الرفّ ١', 'a plain rack keeps its whole name');
    assert.equal(chip(2).classList.contains('has-tag'), true);
    assert.equal(chip(1).classList.contains('has-tag'), false);
    assert.match(said(2), /^الرفّ ٢، /u, 'the whole name is still said');
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../src/panel.css', import.meta.url), 'utf8');
    assert.match(css, /\.rack-chip\.has-tag \.rack-kind\s*\{[^}]*display:\s*none;/u);
    // ت١٠٣: the panel's smallest Arabic text is 12.
    const block = css.match(/\.rack-tag\s*\{[^}]*\}/u)?.[0] ?? '';
    assert.match(block, /font-size:\s*var\(--text-small\);/u);
  });

  await t.test('أكثر من ثلاثة رفوف: العدد وحده في الطابور، ولا كلمة للمؤقت', async () => {
    fake.respond('get_racks', () => ({
      enabled: true,
      racks: [...RACKS.racks, EMPTY_QUEUE].map((rack) => structuredClone(rack)),
    }));
    fake.emit('raff://changed');
    await flush(10);
    assert.equal(rail().classList.contains('is-compact'), true);
    assert.equal(tag(2).textContent, '٣');
    assert.equal(tag(3).textContent, '');
    assert.equal(tag(3).hidden, true);
    assert.equal(tag(4).textContent, '', 'an empty queue has no count to show');
    assert.match(said(3), /^الرفّ ٣، مؤقت، /u, 'the name still says it');
    assert.match(said(4), /^الرفّ ٤، طابور، فارغ/u);
  });

  await t.test('`raff/queue-full` بكلماتها مع رقم الرفّ', async () => {
    selectRowByKeyboard(dom, 'a');
    fake.failCommand('put_on_rack', 'raff/queue-full');
    key({ key: '2', code: 'Digit2', ctrlKey: true, altKey: true, shiftKey: true });
    await flush(6);
    assert.equal(toast(), 'طابور الرفّ ٢ ممتلئ (٢٠ عنصرًا). الصق منه أو أفرغه، ثم أعد المحاولة.');
    assert.doesNotMatch(toast(), /raff\//u);
  });
});

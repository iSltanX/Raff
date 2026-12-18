// «الرفوف» في الإعدادات (المرحلة ١٣): «الوتر والمبدّل»، ونوع كل رفّ (عادي،
// طابور، مؤقت)، ومدة المؤقت، و«أفرغ الرفوف عند إعادة التشغيل»، وملاحظة
// الصفحة، وصياغة التكرار مع الوتر، ومعاينة الطابور في بطاقته.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const settingsHtml = readFileSync(path.join(here, '../src/settings.html'), 'utf8');

const nine = () =>
  Array.from({ length: 9 }, (_, i) => ({ copy: `ctrl+alt+shift+${i + 1}`, paste: `ctrl+alt+${i + 1}` }));

const flush = async (times = 16) => {
  for (let index = 0; index < times; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

function backend() {
  const state = {
    settings: {
      hotkey: 'shift+super+v',
      launchAtLogin: false,
      historyLimit: 500,
      captureEnabled: true,
      respectConcealed: true,
      excludedApps: [],
      learningEnabled: true,
      firstRunShown: true,
      appearance: 'light',
      followSystem: true,
      retentionDays: 0,
      racks: {
        enabled: true,
        count: 4,
        shortcuts: nine(),
        restoreClipboard: true,
        noRestoreApps: [],
        chord: true,
        clearOnRestart: false,
        kinds: ['normal', 'queue', 'normal', 'temporary'],
        temporaryMinutes: 10,
      },
    },
    rackShortcutsOff: [],
    racks: [
      { n: 1, kind: 'normal', queued: 1, expiresAt: null, item: { type: 'text', text: 'واحد', sourceApp: 'Notes', placedAt: Date.now() } },
      { n: 2, kind: 'queue', queued: 3, expiresAt: null, item: { type: 'text', text: 'أول الطابور', sourceApp: 'Notes', placedAt: Date.now() } },
      { n: 3, kind: 'normal', queued: 0, expiresAt: null, item: null },
      { n: 4, kind: 'temporary', queued: 1, expiresAt: Date.now() + 60_000, item: { type: 'text', text: 'مؤقت', sourceApp: 'Notes', placedAt: Date.now() } },
    ],
  };
  const calls = [];
  const listeners = new Map();
  let check = () => [];
  const tauri = {
    core: {
      invoke(command, args) {
        calls.push({ command, args: structuredClone(args) });
        switch (command) {
          case 'get_settings':
            return Promise.resolve({
              settings: structuredClone(state.settings),
              axTrusted: true,
              version: '7.1.0',
              captureAlive: true,
              capturePause: { kind: 'off' },
              unreadableSettings: false,
              pastePermissionNeeded: false,
              voiceOver: false,
              rackShortcutsOff: structuredClone(state.rackShortcutsOff),
            });
          case 'update_settings': {
            const { racks, ...rest } = structuredClone(args.settings);
            Object.assign(state.settings, rest);
            if (racks) Object.assign(state.settings.racks, racks);
            setTimeout(() => {
              for (const handler of listeners.get('raff://changed') ?? []) handler({ event: 'raff://changed', payload: null });
            });
            return Promise.resolve(null);
          }
          case 'get_racks':
            return Promise.resolve({ enabled: true, racks: structuredClone(state.racks) });
          case 'check_hotkey':
            return Promise.resolve(check(args));
          case 'list_running_apps':
            return Promise.resolve([]);
          case 'learning_summary':
            return Promise.resolve([]);
          case 'consume_update_intent':
            return Promise.resolve(false);
          default:
            return Promise.resolve(null);
        }
      },
    },
    event: {
      listen(event, handler) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
        return Promise.resolve(() => listeners.get(event)?.delete(handler));
      },
    },
  };
  return {
    tauri,
    state,
    calls,
    of: (command) => calls.filter((call) => call.command === command),
    answerChecks(fn) {
      check = fn;
    },
  };
}

async function mount() {
  const dom = new JSDOM(settingsHtml, { url: 'http://localhost/settings.html' });
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.matchMedia = () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
  dom.window.localStorage.setItem('raff.settings.active-tab', 'settings-tab-racks');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const fake = backend();
  dom.window.__TAURI__ = fake.tauri;
  await import('../src/js/settings.js?racks-kinds');
  await flush();
  return { dom, fake };
}

test('settings: «الرفوف» — الوتر، والأنواع، والمدة، والإفراغ عند إعادة التشغيل', async (t) => {
  const { dom, fake } = await mount();
  const doc = dom.window.document;
  const byId = (id) => doc.getElementById(id);
  const text = (id) => byId(id).textContent.replace(/\s+/gu, ' ').trim();
  const click = async (id) => {
    byId(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush();
  };
  const change = async (id, value) => {
    byId(id).value = value;
    byId(id).dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await flush();
  };
  const lastRacksSave = () => fake.of('update_settings').at(-1).args.settings.racks;

  await t.test('«الوتر والمبدّل»: بعد «عدد الرفوف»، بوصفه، مضاء افتراضيًا', () => {
    const toggle = byId('chord-toggle');
    assert.ok(toggle, 'the switch exists');
    assert.equal(toggle.getAttribute('role'), 'switch');
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    assert.equal(text('chord-label'), 'الوتر والمبدّل');
    assert.equal(text('chord-sub'), 'اضغط ⌃⌥C أو ⌃⌥V ثم رقم الرفّ. وأمسك ⌃⌥V لترى الرفوف وتختار منها.');
    assert.ok(byId('chord-sub').querySelectorAll('bdi').length >= 2, 'keys are isolated');
    assert.equal(toggle.getAttribute('aria-labelledby'), 'chord-label');
    assert.equal(toggle.getAttribute('aria-describedby').split(' ')[0], 'chord-sub');
    const count = byId('racks-count').closest('.row');
    assert.equal(count.nextElementSibling, toggle.closest('.row'), 'right after the count');
  });

  await t.test('الضغط عليه يحفظ `racks.chord` وحده', async () => {
    await click('chord-toggle');
    assert.deepEqual(lastRacksSave(), { chord: false });
    assert.equal(byId('chord-toggle').getAttribute('aria-checked'), 'false');
    await click('chord-toggle');
    assert.deepEqual(lastRacksSave(), { chord: true });
  });

  await t.test('لا سطر تحته ما لم يؤخذ مفتاحه', () => {
    assert.equal(byId('chord-off').hidden, true);
    assert.equal(byId('chord-off').textContent, '');
  });

  await t.test('بطاقة كل رفّ: قائمة «نوعه» بأربعة خيارات، وقيمتها من الإعدادات', () => {
    const select = byId('rack-2-kind');
    assert.equal(select.tagName, 'SELECT');
    assert.deepEqual([...select.options].map((o) => [o.value, o.textContent]), [
      ['normal', 'عادي'],
      ['queue', 'طابور'],
      ['temporary', 'مؤقت'],
      ['temporaryQueue', 'طابور مؤقت'],
    ]);
    assert.equal(select.value, 'queue');
    assert.equal(byId('rack-1-kind').value, 'normal');
    assert.equal(byId('rack-3-kind').value, 'normal');
    assert.equal(byId('rack-4-kind').value, 'temporary');
    const name = select.getAttribute('aria-label') ?? '';
    assert.match(name, /نوع/u);
    assert.match(name, /الرفّ 2/u, 'names its rack');
  });

  await t.test('سطر النوع: الطابور والمؤقت، والعادي بلا سطر', () => {
    assert.equal(text('rack-2-kind-note'), 'يُضاف إليه كل ما تنسخه إليه، ويُلصق أوله ثم يُزال.');
    assert.equal(text('rack-4-kind-note'), 'يفرغ عند قفل الشاشة، وبعد المدة المختارة. ولا يُحفظ على القرص.');
    assert.equal(byId('rack-1-kind-note').hidden, true);
    assert.equal(byId('rack-1-kind-note').textContent, '');
    assert.match(byId('rack-2-kind').getAttribute('aria-describedby') ?? '', /rack-2-kind-note/u);
  });

  await t.test('تغيير النوع يحفظ القائمة كاملة (تسعة) ويغيّر السطر', async () => {
    await change('rack-1-kind', 'queue');
    assert.deepEqual(lastRacksSave(), {
      kinds: ['queue', 'queue', 'normal', 'temporary', 'normal', 'normal', 'normal', 'normal', 'normal'],
    });
    assert.equal(text('rack-1-kind-note'), 'يُضاف إليه كل ما تنسخه إليه، ويُلصق أوله ثم يُزال.');
    await change('rack-1-kind', 'normal');
    assert.equal(lastRacksSave().kinds[0], 'normal');
    assert.equal(byId('rack-1-kind-note').hidden, true);
  });

  await t.test('«مدة الرفّ المؤقت»: خيارات أربعة، ظاهرة لأن رفّ 4 مؤقت', async () => {
    const select = byId('racks-temp-minutes');
    assert.equal(byId('racks-temp-row').hidden, false);
    assert.deepEqual([...select.options].map((o) => [o.value, o.textContent]), [
      ['2', 'دقيقتان'],
      ['10', '10 دقائق'],
      ['30', '30 دقيقة'],
      ['60', 'ساعة'],
    ]);
    assert.equal(select.value, '10');
    assert.equal(text('racks-temp-label'), 'مدة الرفّ المؤقت');
    assert.equal(select.getAttribute('aria-labelledby'), 'racks-temp-label');
    await change('racks-temp-minutes', '30');
    assert.deepEqual(lastRacksSave(), { temporaryMinutes: 30 });
  });

  await t.test('قيمة محفوظة غيرها تظهر خيارًا خامسًا بعددها', async () => {
    // Rust's `raff://changed` follows a save and the window reads again.
    fake.state.settings.racks.temporaryMinutes = 45;
    await change('rack-4-kind', 'temporary');
    const options = [...byId('racks-temp-minutes').options].map((o) => [o.value, o.textContent]);
    assert.deepEqual(options.at(-1), ['45', '45 دقيقة']);
    assert.equal(options.length, 5);
    assert.equal(byId('racks-temp-minutes').value, '45');
  });

  await t.test('بلا رفّ مؤقت يختفي صفّ المدة', async () => {
    await change('rack-4-kind', 'normal');
    assert.equal(byId('racks-temp-row').hidden, true);
    await change('rack-4-kind', 'temporary');
    assert.equal(byId('racks-temp-row').hidden, false);
  });

  await t.test('«أفرغ الرفوف عند إعادة التشغيل»: مطفأ، بوصفه، ويحفظ', async () => {
    const toggle = byId('clear-on-restart-toggle');
    assert.equal(toggle.getAttribute('aria-checked'), 'false');
    assert.equal(text('clear-on-restart-label'), 'أفرغ الرفوف عند إعادة التشغيل');
    assert.equal(text('clear-on-restart-sub'), 'لا يُحفظ ما عليها على القرص، وتبدأ فارغة كل مرة.');
    assert.equal(toggle.getAttribute('aria-labelledby'), 'clear-on-restart-label');
    assert.equal(toggle.getAttribute('aria-describedby'), 'clear-on-restart-sub');
    assert.equal(byId('racks-clipboard').contains(toggle), true, 'in the clipboard group');
    await click('clear-on-restart-toggle');
    assert.deepEqual(lastRacksSave(), { clearOnRestart: true });
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
  });

  await t.test('ملاحظة الصفحة', () => {
    assert.equal(
      text('racks-note'),
      'تُحفظ الرفوف على جهازك في مجلد لها وحدها، ولا تدخل النسخة الاحتياطية. والرفّ المؤقت لا يُكتب على القرص أبدًا، والمقفل يُكتب مشفّرًا لا يُفتح إلا على هذا الجهاز.'
    );
  });

  await t.test('معاينة الطابور: أوله، ومعه «وفيه 3»؛ وغير الطابور بلا عدد', () => {
    const queue = byId('rack-2-preview');
    assert.match(queue.textContent, /أول الطابور/u);
    assert.match(queue.textContent, /وفيه 3/u);
    assert.doesNotMatch(byId('rack-1-preview').textContent, /وفيه/u);
    assert.doesNotMatch(byId('rack-4-preview').textContent, /وفيه/u);
  });

  await t.test('طابور فيه واحد لا يقول «وفيه 1»', async () => {
    fake.state.racks[1].queued = 1;
    await change('rack-2-kind', 'queue');
    assert.doesNotMatch(byId('rack-2-preview').textContent, /وفيه/u);
    fake.state.racks[1].queued = 3;
  });

  await t.test('الوتر: اختصار رفّ يأخذ ⌃⌥V أو ⌃⌥C فيقول ذلك تحت المفتاح', async () => {
    fake.state.rackShortcutsOff = [{ kind: 'chordPaste' }];
    await click('chord-toggle');
    await click('chord-toggle');
    assert.equal(text('chord-off'), '⌃⌥V مأخوذ لاختصار رفّ، فلا يعمل الوتر للّصق.');
    assert.equal(byId('chord-off').hidden, false);
    assert.match(byId('chord-toggle').getAttribute('aria-describedby'), /chord-off/u);
    fake.state.rackShortcutsOff = [{ kind: 'chordCopy' }];
    await click('chord-toggle');
    await click('chord-toggle');
    assert.equal(text('chord-off'), '⌃⌥C مأخوذ لاختصار رفّ، فلا يعمل الوتر للنسخ.');
    fake.state.rackShortcutsOff = [];
    await click('chord-toggle');
    await click('chord-toggle');
    assert.equal(byId('chord-off').hidden, true);
    assert.equal(byId('chord-off').textContent, '');
  });

  await t.test('صياغة التكرار: ⌃⌥V للوتر والمبدّل، و⌃⌥C للوتر', async () => {
    fake.answerChecks(() => [{ kind: 'duplicate', with: { kind: 'chordPaste' } }]);
    byId('rack-1-paste').click();
    dom.window.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'v', code: 'KeyV', ctrlKey: true, altKey: true })
    );
    await flush();
    assert.match(text('rack-1-status'), /مأخوذ للوتر والمبدّل \(⌃⌥V\)\. اختر غيره\.$/u);
    fake.answerChecks(() => [{ kind: 'duplicate', with: { kind: 'chordCopy' } }]);
    byId('rack-1-paste').click();
    dom.window.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'c', code: 'KeyC', ctrlKey: true, altKey: true })
    );
    await flush();
    assert.match(text('rack-1-status'), /مأخوذ للوتر \(⌃⌥C\)\. اختر غيره\.$/u);
  });
});

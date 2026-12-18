// «الرفّ المقفل» في تبويب «الرفوف» (المرحلة ١٣ب): «مقفل» نوعٌ لا يُعرض إلا
// على جهاز يقدر عليه، ومعاينته «••••» وقفل لا شيء من محتواه، وحقل سرّي يُقفل
// ما فيه ويُفرغ فورًا، و«قُفل هذا الرفّ على جهاز آخر» مع «أفرغ»، و«اطلب
// التأكيد قبل الفتح» بأمره الخاص لا بحفظ الإعدادات، وإلغاء التأكيد يُبقيه.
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

const dots = () => ({ type: 'text', text: '••••', sourceApp: '', placedAt: Date.now(), hasImage: false });

function backend({ available = true, kinds = ['locked', 'normal', 'locked'] } = {}) {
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
        count: 3,
        shortcuts: nine(),
        restoreClipboard: true,
        noRestoreApps: [],
        chord: true,
        clearOnRestart: false,
        kinds,
        temporaryMinutes: 10,
        lockedConfirm: true,
      },
    },
    racks: [
      { n: 1, kind: kinds[0], queued: 1, expiresAt: null, item: dots(), sealState: 'ok' },
      { n: 2, kind: kinds[1], queued: 1, expiresAt: null, item: { type: 'text', text: 'واحد', sourceApp: 'Notes', placedAt: Date.now() }, sealState: null },
      { n: 3, kind: kinds[2], queued: 1, expiresAt: null, item: dots(), sealState: 'otherDevice' },
    ],
    sealAnswers: [],
    confirmAnswers: [],
  };
  const calls = [];
  const listeners = new Map();
  const changed = () =>
    setTimeout(() => {
      for (const handler of listeners.get('raff://changed') ?? []) handler({ event: 'raff://changed', payload: null });
    });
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
              rackShortcutsOff: [],
            });
          case 'update_settings': {
            const { racks, ...rest } = structuredClone(args.settings);
            Object.assign(state.settings, rest);
            if (racks) Object.assign(state.settings.racks, racks);
            changed();
            return Promise.resolve(null);
          }
          case 'get_racks':
            return Promise.resolve({ enabled: true, racks: structuredClone(state.racks), lockedAvailable: available });
          case 'seal_onto_rack': {
            const answer = state.sealAnswers.shift();
            if (answer) return Promise.reject(answer);
            changed();
            return Promise.resolve(null);
          }
          case 'set_locked_confirm': {
            const answer = state.confirmAnswers.shift();
            if (answer) return Promise.reject(answer);
            state.settings.racks.lockedConfirm = args.on;
            changed();
            return Promise.resolve(null);
          }
          case 'check_hotkey':
          case 'list_running_apps':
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
  return { tauri, state, calls, of: (command) => calls.filter((call) => call.command === command) };
}

async function mount(options, tag) {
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
  const fake = backend(options);
  dom.window.__TAURI__ = fake.tauri;
  await import(`../src/js/settings.js?${tag}`);
  await flush();
  return { dom, fake };
}

test('settings: «الرفّ المقفل» في تبويب «الرفوف»', async (t) => {
  const { dom, fake } = await mount({}, 'racks-locked');
  const doc = dom.window.document;
  const byId = (id) => doc.getElementById(id);
  const text = (id) => byId(id).textContent.replace(/\s+/gu, ' ').trim();
  const click = async (el) => {
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush();
  };
  const type = (el, value) => {
    el.value = value;
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  };

  await t.test('«مقفل» خيار خامس حيث يقدر الجهاز عليه', () => {
    const select = byId('rack-2-kind');
    assert.deepEqual(
      [...select.options].map((o) => [o.value, o.textContent]),
      [
        ['normal', 'عادي'],
        ['queue', 'طابور'],
        ['temporary', 'مؤقت'],
        ['temporaryQueue', 'طابور مؤقت'],
        ['locked', 'مقفل'],
      ]
    );
    assert.equal(byId('rack-1-kind').value, 'locked');
    assert.equal(
      text('rack-1-kind-note'),
      'يُحفظ مشفّرًا، ولا يُفتح إلا على هذا الجهاز. ويفرغ إن غيّرت نوعه.'
    );
  });

  await t.test('معاينة المقفل «••••» وقفل، ولقارئ الشاشة «رفّ مقفل»: لا شيء من محتواه', () => {
    const preview = byId('rack-1-preview');
    const shown = preview.querySelector('.rack-text');
    assert.equal(shown.textContent, '••••');
    assert.equal(shown.getAttribute('aria-hidden'), 'true', 'VoiceOver does not read the dots');
    assert.equal(preview.querySelector('.sr-only')?.textContent, 'رفّ مقفل');
    assert.ok(preview.querySelector('.icon.rack-lock'), 'a lock');
    assert.equal(byId('rack-1-clear').disabled, false, '«أفرغ» empties it');
  });

  await t.test('قُفل على جهاز آخر: يقول ذلك، و«أفرغ» متاح', () => {
    assert.match(text('rack-3-preview'), /قُفل هذا الرفّ على جهاز آخر، فلا يُفتح هنا\./u);
    assert.equal(byId('rack-3-clear').disabled, false);
  });

  await t.test('الحقل السرّي: للرفّ المقفل وحده، كلمة مرور بلا إكمال', () => {
    const secret = byId('rack-1-secret');
    assert.equal(secret.type, 'password');
    assert.equal(secret.getAttribute('autocomplete'), 'off');
    assert.equal(secret.closest('.rack-secret').hidden, false);
    assert.match(secret.getAttribute('aria-label'), /الرفّ 1/u);
    assert.equal(byId('rack-2-secret').closest('.rack-secret').hidden, true, 'a normal rack has none');
    assert.equal(byId('rack-1-seal').disabled, true, 'nothing to lock yet');
  });

  await t.test('«اقفل» يُرسل ما كُتب، ويُفرغ الحقل قبل الجواب', async () => {
    const secret = byId('rack-1-secret');
    type(secret, 'RAFF-13B-FIELD');
    assert.equal(byId('rack-1-seal').disabled, false);
    byId('rack-1-seal').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    assert.equal(secret.value, '', 'out of the field at once');
    await flush();
    assert.deepEqual(fake.of('seal_onto_rack').at(-1).args, { n: 1, text: 'RAFF-13B-FIELD' });
    assert.equal(text('rack-1-status'), 'قُفل على الرفّ 1.');
    assert.equal(
      fake.of('update_settings').filter((call) => JSON.stringify(call.args).includes('RAFF-13B')).length,
      0,
      'the secret never travels with the settings'
    );
  });

  await t.test('Enter يُقفل أيضًا، والرفض يُقال بكلماته', async () => {
    const secret = byId('rack-1-secret');
    fake.state.sealAnswers.push('raff/secret-invalid');
    type(secret, 'x');
    secret.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(secret.value, '');
    await flush();
    assert.equal(fake.of('seal_onto_rack').length, 2);
    assert.equal(text('rack-1-status'), 'السرّ فارغ، أو أطول مما يُحفظ.');
    assert.doesNotMatch(text('rack-1-status'), /raff\//u);
  });

  await t.test('«اطلب التأكيد قبل الفتح»: يظهر مع رفّ مقفل، مفعّلًا', () => {
    const row = byId('locked-confirm-row');
    assert.equal(row.hidden, false);
    assert.equal(byId('racks-clipboard').contains(row), true);
    assert.equal(byId('locked-confirm-toggle').getAttribute('aria-checked'), 'true');
    assert.equal(text('locked-confirm-label'), 'اطلب التأكيد قبل الفتح');
    assert.equal(
      text('locked-confirm-sub'),
      'يُطلب تأكيدك مرة واحدة حتى تُقفل الشاشة أو ينام الجهاز. وبدونه يُلصق المقفل بلا سؤال، ويبقى مشفّرًا.'
    );
  });

  await t.test('إطفاؤه بأمره الخاص، وإلغاء التأكيد يُبقيه مفعّلًا', async () => {
    const saves = fake.of('update_settings').length;
    fake.state.confirmAnswers.push('raff/locked-cancelled');
    await click(byId('locked-confirm-toggle'));
    assert.deepEqual(fake.of('set_locked_confirm').at(-1).args, { on: false });
    assert.equal(fake.of('update_settings').length, saves, 'not through the settings patch');
    assert.equal(byId('locked-confirm-toggle').getAttribute('aria-checked'), 'true', 'still on');
    assert.equal(text('locked-confirm-status'), 'أُلغي التأكيد، فبقي الخيار كما كان.');
    await click(byId('locked-confirm-toggle'));
    assert.equal(byId('locked-confirm-toggle').getAttribute('aria-checked'), 'false');
    assert.equal(text('locked-confirm-status'), '');
    await click(byId('locked-confirm-toggle'));
    assert.deepEqual(fake.of('set_locked_confirm').at(-1).args, { on: true });
    assert.equal(byId('locked-confirm-toggle').getAttribute('aria-checked'), 'true');
  });
});

test('settings: جهاز بلا Secure Enclave لا يُعرض فيه «مقفل»', async () => {
  const { dom } = await mount({ available: false, kinds: ['normal', 'normal', 'normal'] }, 'racks-locked-none');
  const doc = dom.window.document;
  const values = [...doc.getElementById('rack-1-kind').options].map((o) => o.value);
  assert.deepEqual(values, ['normal', 'queue', 'temporary', 'temporaryQueue']);
  assert.equal(doc.getElementById('locked-confirm-row').hidden, true);
});

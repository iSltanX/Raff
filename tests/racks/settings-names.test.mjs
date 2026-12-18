// «الرفوف» في الإعدادات (3.2): اسم كل رفّ ورمزه، ونوع «طابور مؤقت» ومدته،
// و«كرّر الطابور» لرفّ الطابور وحده.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const settingsHtml = readFileSync(path.join(here, '../../src/settings.html'), 'utf8');

const nine = () => Array.from({ length: 9 }, (_, i) => ({ copy: `ctrl+alt+shift+${i + 1}`, paste: `ctrl+alt+${i + 1}` }));

const flush = async (times = 16) => {
  for (let index = 0; index < times; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

function backend() {
  const state = {
    settings: {
      hotkey: 'shift+super+v',
      captureEnabled: true,
      firstRunShown: true,
      racks: {
        enabled: true,
        count: 3,
        shortcuts: nine(),
        restoreClipboard: true,
        noRestoreApps: [],
        chord: true,
        clearOnRestart: false,
        kinds: ['normal', 'queue', 'normal'],
        temporaryMinutes: 10,
        names: ['', 'الردود', ''],
        symbols: ['', '✉️', ''],
      },
    },
  };
  const calls = [];
  const listeners = new Map();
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
            return Promise.resolve(null);
          }
          case 'get_racks':
            return Promise.resolve({
              enabled: true,
              racks: [1, 2, 3].map((n) => ({ n, kind: state.settings.racks.kinds[n - 1], queued: 0, expiresAt: null, item: null })),
            });
          default:
            return Promise.resolve(command === 'check_hotkey' || command.startsWith('list') || command.startsWith('learning') ? [] : null);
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
  return { tauri, state, of: (command) => calls.filter((call) => call.command === command) };
}

test('settings: a rack’s name, symbol, temporary queue and repeat', async (t) => {
  const dom = new JSDOM(settingsHtml, { url: 'http://localhost/settings.html' });
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  dom.window.localStorage.setItem('raff.settings.active-tab', 'settings-tab-racks');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const fake = backend();
  dom.window.__TAURI__ = fake.tauri;
  await import('../../src/js/settings.js?racks-names');
  await flush();
  const doc = dom.window.document;
  const byId = (id) => doc.getElementById(id);
  const lastRacksSave = () => fake.of('update_settings').at(-1)?.args.settings.racks;
  const type = async (id, value) => {
    byId(id).value = value;
    byId(id).dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await flush();
  };

  await t.test('الاسم والرمز كما حُفظا، والبطاقة تُسمّى بهما', () => {
    assert.equal(byId('rack-2-name').value, 'الردود');
    assert.equal(byId('rack-2-symbol').value, '✉️');
    assert.equal(byId('rack-1-name').value, '');
    assert.equal(byId('rack-2-title').textContent, 'الرفّ 2 · ✉️ الردود');
    assert.equal(byId('rack-1-title').textContent, 'الرفّ 1');
    assert.equal(byId('rack-2-name').getAttribute('aria-label'), 'اسم الرفّ 2');
    assert.match(byId('rack-2-name-hint').textContent, /يبقى الرقم والاختصار/u);
  });

  await t.test('تسمية رفّ تحفظ القائمة كاملة (تسعة)، والباقي كما كان', async () => {
    await type('rack-3-name', '  المشروع الحالي ');
    assert.deepEqual(lastRacksSave(), { names: ['', 'الردود', 'المشروع الحالي', '', '', '', '', '', ''] });
    assert.equal(byId('rack-3-title').textContent, 'الرفّ 3 · المشروع الحالي');
  });

  await t.test('مسح الاسم يعيد الرقم', async () => {
    await type('rack-2-name', '');
    await type('rack-3-name', '');
    assert.deepEqual(lastRacksSave(), { names: [] }, 'no name left: none written');
    assert.equal(byId('rack-2-title').textContent, 'الرفّ 2 · ✉️');
    await type('rack-2-symbol', '');
    assert.equal(byId('rack-2-title').textContent, 'الرفّ 2');
  });

  await t.test('اسم أطول من 40 حرفًا لا يُحفظ، ويُقال لماذا', async () => {
    const before = fake.of('update_settings').length;
    await type('rack-1-name', 'ا'.repeat(41));
    assert.equal(fake.of('update_settings').length, before);
    assert.match(byId('rack-1-status').textContent, /أطول من 40 حرفًا/u);
  });

  await t.test('«طابور مؤقت» نوع في القائمة، وسطره، ومدته ظاهرة', async () => {
    const values = [...byId('rack-1-kind').options].map((o) => [o.value, o.textContent]);
    assert.deepEqual(values.at(-1), ['temporaryQueue', 'طابور مؤقت']);
    assert.equal(byId('racks-temp-row').hidden, true);
    byId('rack-1-kind').value = 'temporaryQueue';
    byId('rack-1-kind').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await flush();
    assert.equal(lastRacksSave().kinds[0], 'temporaryQueue');
    assert.match(byId('rack-1-kind-note').textContent, /في الذاكرة وحدها/u);
    assert.equal(byId('racks-temp-row').hidden, false, 'its time is chosen beside the temporary rack’s');
  });

  await t.test('«كرّر الطابور» لرفّ الطابور وحده، ويحفظ القائمة', async () => {
    assert.equal(byId('rack-2-loop').closest('.rack-loop-row').hidden, false);
    assert.equal(byId('rack-1-loop').closest('.rack-loop-row').hidden, true, 'a temporary queue never repeats');
    assert.equal(byId('rack-3-loop').closest('.rack-loop-row').hidden, true);
    assert.equal(byId('rack-2-loop').getAttribute('aria-checked'), 'false');
    byId('rack-2-loop').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush();
    assert.deepEqual(lastRacksSave(), { loops: [false, true, false, false, false, false, false, false, false] });
    assert.equal(byId('rack-2-loop').getAttribute('aria-checked'), 'true');
    assert.equal(byId('rack-2-loop-label').textContent, 'كرّر الطابور');
  });
});

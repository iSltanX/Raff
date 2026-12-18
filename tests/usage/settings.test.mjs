// خيار «الأكثر استخدامًا» في «التعلّم» (4.2): مغلق حتى يُختار، ويُعطَّل مع
// إيقاف التعلّم، ويُحفظ في Rust.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const html = readFileSync(new URL('../../src/settings.html', import.meta.url), 'utf8');
const SETTINGS = {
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
};
const flush = async (times = 14) => {
  for (let index = 0; index < times; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('settings: the section is off until turned on, and follows learning', async (t) => {
  const dom = new JSDOM(html, { url: 'http://localhost/settings.html' });
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.matchMedia = () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const view = { enabled: false, learning: true, ids: [] };
  const sets = [];
  let settings = { ...SETTINGS };
  let changed = null;
  dom.window.__TAURI__ = {
    core: {
      invoke(command, args) {
        if (command === 'get_settings') return Promise.resolve({ settings: structuredClone(settings), axTrusted: true, version: '6.0.1' });
        if (command === 'get_usage') return Promise.resolve(structuredClone({ ...view, learning: settings.learningEnabled }));
        if (command === 'set_usage_section') {
          sets.push(args.enabled);
          view.enabled = args.enabled;
          return Promise.resolve(null);
        }
        if (command === 'update_settings') {
          settings = { ...settings, ...args.settings };
          changed?.();
          return Promise.resolve(null);
        }
        if (command === 'list_running_apps') return Promise.resolve([]);
        if (command === 'consume_update_intent') return Promise.resolve(false);
        return Promise.resolve(null);
      },
    },
    event: {
      listen: (event, handler) => {
        if (event === 'raff://changed') changed = handler;
        return Promise.resolve(() => {});
      },
    },
  };
  await import('../../src/js/settings.js?usage-settings');
  await flush();
  const toggle = dom.window.document.getElementById('usage-toggle');

  await t.test('off, and turned on by a press', async () => {
    assert.ok(toggle, 'in the learning rows');
    assert.ok(toggle.closest('.settings-rows').querySelector('#learning-toggle'));
    assert.equal(toggle.getAttribute('aria-checked'), 'false');
    toggle.click();
    await flush();
    assert.deepEqual(sets, [true]);
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    assert.equal(toggle.disabled, false);
  });

  await t.test('with learning off it cannot be pressed', async () => {
    dom.window.document.getElementById('learning-toggle').click();
    await flush();
    assert.equal(toggle.disabled, true);
  });
});

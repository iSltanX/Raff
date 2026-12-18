// «سياسة كل تطبيق» in Settings › الخصوصية (feature 20, 4.1): each app with a
// policy shows its three choices; a change is saved as `appPolicies`, the
// focus kept where it was; «راجع ما حُفظ» counts what is held from the app,
// and forgetting it is a separate decision behind a confirmation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const settingsHtml = readFileSync(path.join(here, '../../src/settings.html'), 'utf8');

const SETTINGS = {
  hotkey: 'shift+super+v',
  launchAtLogin: false,
  historyLimit: 500,
  captureEnabled: true,
  respectConcealed: true,
  excludedApps: [],
  appPolicies: [
    { bundleId: 'com.example.messages', name: 'Messages', capture: true, storage: 'disk', retention: { kind: 'general' } },
  ],
  learningEnabled: true,
  firstRunShown: true,
  appearance: 'light',
  followSystem: true,
};

const flush = async (times = 14) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let settings = structuredClone(SETTINGS);
const calls = [];
const dom = new JSDOM(settingsHtml, { url: 'http://localhost/settings.html' });
dom.window.Element.prototype.scrollIntoView = () => {};
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
dom.window.__TAURI__ = {
  core: {
    invoke(command, args) {
      calls.push({ command, args: structuredClone(args) });
      switch (command) {
        case 'get_settings':
          return Promise.resolve({ settings: structuredClone(settings), axTrusted: true, version: '5.0.1', captureAlive: true });
        case 'update_settings':
          settings = { ...settings, ...structuredClone(args.settings) };
          return Promise.resolve(null);
        case 'list_running_apps':
          return Promise.resolve([
            { name: 'Messages', bundleId: 'com.example.messages' },
            { name: 'Mail', bundleId: 'com.example.mail' },
          ]);
        case 'saved_from_app':
          return Promise.resolve({ onDisk: 4, inMemory: 2, pinned: 1 });
        case 'forget_from_app':
          return Promise.resolve(6);
        case 'learning_summary':
          return Promise.resolve([]);
        case 'consume_update_intent':
          return Promise.resolve(false);
        default:
          return Promise.resolve(null);
      }
    },
  },
  event: { listen: () => Promise.resolve(() => {}) },
};
await import('../../src/js/settings.js?policies');
await flush();

const doc = dom.window.document;
const byKey = (key) => [...doc.querySelectorAll('[data-policy-key]')].find((n) => n.dataset.policyKey === key);
const saves = () => calls.filter((call) => call.command === 'update_settings');
const change = async (control, value) => {
  control.focus();
  control.value = value;
  control.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await flush();
};

test('the group sits in «الخصوصية», after what is never saved', () => {
  const group = doc.getElementById('policies-group');
  assert.ok(group);
  assert.ok(group.closest('#settings-panel-privacy'), 'in the privacy page');
  assert.equal(group.previousElementSibling, doc.getElementById('excluded-manager').closest('.settings-group'));
  assert.match(group.textContent, /سياسة كل تطبيق/u);
  const rows = doc.querySelectorAll('#policy-list .policy-row');
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent, /Messages/u);
  assert.equal(doc.getElementById('policy-empty').hidden, true);
  assert.equal(calls.filter((c) => c.command === 'list_running_apps').length, 0, 'the open apps are read when asked for');
});

test('storage: memory alone, saved, the focus kept on the control', async () => {
  await change(byKey('com.example.messages:storage'), 'memory');
  const saved = saves().at(-1).args.settings.appPolicies;
  assert.equal(saved[0].storage, 'memory');
  assert.deepEqual(saved[0].retention, { kind: 'session' });
  assert.equal(byKey('com.example.messages:retention').value, 'session', 'the choice shown is the one kept');
  assert.equal(doc.activeElement?.dataset.policyKey, 'com.example.messages:storage');
  // Memory offers no «general»; it offers «حتى إنهاء الجلسة».
  const kinds = [...byKey('com.example.messages:retention').options].map((o) => o.value);
  assert.deepEqual(kinds, ['days', 'lock', 'session']);
  assert.match(doc.querySelector('.policy-row').textContent, /لا يُكتب في أي ملف/u);
});

test('retention: a number of days, then days changed', async () => {
  await change(byKey('com.example.messages:retention'), 'days');
  assert.deepEqual(saves().at(-1).args.settings.appPolicies[0].retention, { kind: 'days', days: 30 });
  const days = byKey('com.example.messages:days');
  assert.equal(days.hidden, false);
  assert.equal(days.getAttribute('dir'), 'ltr');
  await change(days, '7');
  assert.deepEqual(saves().at(-1).args.settings.appPolicies[0].retention, { kind: 'days', days: 7 });
});

test('capture off: the other two wait, kept', async () => {
  byKey('com.example.messages:capture').click();
  await flush();
  const saved = saves().at(-1).args.settings.appPolicies[0];
  assert.equal(saved.capture, false);
  assert.equal(saved.storage, 'memory');
  assert.equal(byKey('com.example.messages:storage').disabled, true);
});

test('«راجع ما حُفظ», then forgetting it behind a confirmation', async () => {
  byKey('com.example.messages:review').click();
  await flush();
  assert.deepEqual(calls.filter((c) => c.command === 'saved_from_app').at(-1).args, { bundleId: 'com.example.messages' });
  const box = doc.querySelector('.policy-saved');
  assert.match(box.textContent, /4/u);
  assert.match(box.textContent, /2/u);
  byKey('com.example.messages:forget').click();
  await flush(4);
  const overlay = doc.getElementById('confirm-overlay');
  assert.equal(overlay.hidden, false, 'asked first');
  assert.match(doc.getElementById('confirm-title').textContent, /Messages/u);
  assert.match(doc.getElementById('confirm-text').textContent, /6/u);
  doc.getElementById('confirm-accept').click();
  await flush();
  assert.deepEqual(calls.filter((c) => c.command === 'forget_from_app').at(-1).args, { bundleId: 'com.example.messages' });
  assert.doesNotMatch(doc.getElementById('confirm-title').textContent, /Messages/u, 'the dialog’s own words are back');
});

test('adding a policy for an app open now; one per app', async () => {
  doc.getElementById('policy-open').click();
  await flush();
  const picker = doc.getElementById('policy-running-apps');
  assert.deepEqual([...picker.options].map((o) => o.value), ['com.example.mail'], 'an app with a policy is not offered again');
  doc.getElementById('policy-add').click();
  await flush();
  const saved = saves().at(-1).args.settings.appPolicies;
  assert.deepEqual(saved.map((p) => p.bundleId), ['com.example.messages', 'com.example.mail']);
  assert.deepEqual(saved[1], { bundleId: 'com.example.mail', name: 'Mail', capture: true, storage: 'disk', retention: { kind: 'general' } });
});

test('removing a policy', async () => {
  byKey('com.example.mail:remove').click();
  await flush();
  assert.deepEqual(saves().at(-1).args.settings.appPolicies.map((p) => p.bundleId), ['com.example.messages']);
});

// «اللغة / Language» in «عام» (i18n-contract §1): two choices, each named in
// its own language; choosing one saves `language` and the window switches at
// once, with no reload — its texts, its direction, its arrow keys. Rust's
// `language-changed` switches it too. Numbers stay 123 in both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { setLanguage } from '../../src/js/i18n.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const settingsHtml = readFileSync(path.join(here, '../../src/settings.html'), 'utf8');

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
  retentionDays: 0,
  racks: { enabled: true, count: 3, restoreClipboard: true, noRestoreApps: [] },
};

const flush = async (times = 16) => {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

let mounts = 0;

async function mount(start = {}) {
  setLanguage('ar');
  let settings = { ...structuredClone(SETTINGS), ...start };
  const calls = [];
  const listeners = new Map();
  const dom = new JSDOM(settingsHtml, { url: 'http://localhost/settings.html' });
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  dom.window.__TAURI__ = {
    core: {
      invoke(command, args) {
        calls.push({ command, args: structuredClone(args) });
        if (command === 'get_settings') {
          return Promise.resolve({ settings: structuredClone(settings), axTrusted: false, version: '9.1.0' });
        }
        if (command === 'update_settings') {
          settings = { ...settings, ...structuredClone(args.settings) };
          return Promise.resolve(null);
        }
        if (command === 'get_racks') {
          return Promise.resolve({ racks: [{ n: 1, item: { text: 'نص منسوخ ١٢٣', placedAt: Date.now(), sourceApp: '' } }] });
        }
        if (command === 'list_running_apps' || command === 'learning_summary') return Promise.resolve([]);
        return Promise.resolve(null);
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
  mounts += 1;
  await import(`../../src/js/settings.js?language-${mounts}`);
  await flush();
  const doc = dom.window.document;
  const byId = (id) => doc.getElementById(id);
  const click = async (node) => {
    node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush();
  };
  const emit = async (event, payload) => {
    for (const handler of listeners.get(event) ?? []) handler({ event, payload });
    await flush();
  };
  return { dom, doc, byId, click, emit, calls, saved: () => settings };
}

const text = (node) => node.textContent.replace(/\s+/gu, ' ').trim();
const ARABIC = /[\u0620-\u064a]/u;

test('«اللغة / Language» sits in «عام», each language named in its own', async () => {
  const { doc, byId } = await mount();
  const row = byId('language-segments');
  assert.ok(byId('settings-panel-general').contains(row));
  assert.equal(row.getAttribute('role'), 'radiogroup');
  assert.equal(text(byId('language-label')), 'اللغة / Language');
  const [ar, en] = row.querySelectorAll('[role="radio"]');
  assert.equal(text(ar), 'العربية');
  assert.equal(ar.getAttribute('lang'), 'ar');
  assert.equal(text(en), 'English');
  assert.equal(en.getAttribute('lang'), 'en');
  assert.equal(ar.getAttribute('aria-checked'), 'true', 'Arabic where the settings name none');
  assert.equal(en.getAttribute('aria-checked'), 'false');
  assert.equal(doc.documentElement.dir, 'rtl');
});

test('choosing English saves `language` and switches the window live', async () => {
  const { dom, doc, byId, click, calls, saved } = await mount();
  const reloads = [];
  dom.window.addEventListener('beforeunload', () => reloads.push(1));
  const [, en] = byId('language-segments').querySelectorAll('[role="radio"]');
  await click(en);

  assert.deepEqual(calls.filter((c) => c.command === 'update_settings').at(-1).args, { settings: { language: 'en' } });
  assert.equal(saved().language, 'en');
  assert.equal(doc.documentElement.lang, 'en');
  assert.equal(doc.documentElement.dir, 'ltr');
  assert.equal(doc.title, 'Raff Settings');
  assert.deepEqual(
    [...doc.querySelectorAll('#settings-tabs [role="tab"]')].filter((tab) => !tab.hidden).map(text),
    ['General', 'Capture', 'Privacy', 'Racks', 'Transforms', 'About']
  );
  assert.equal(text(byId('language-label')), 'Language / اللغة');
  assert.equal(en.getAttribute('aria-checked'), 'true');
  // Drawn from the settings, in English too.
  assert.equal(text(byId('hotkey-sub')), 'Click the shortcut, then press the new combination');
  assert.equal(text(byId('accessibility-sub')), 'Automatic paste is off: the item is copied for you to paste. What you copy is saved as usual.');
  assert.equal(text(byId('settings-version')), 'Version \u20669.1.0\u2069');
  assert.equal(byId('history-limit').options[0].textContent, '200 items');
  assert.equal(byId('racks-count').options[1].textContent, '2 racks');
  assert.equal(byId('manage-excluded').textContent, 'Manage…');
  assert.equal(byId('window-close').getAttribute('aria-label'), 'Close Settings');
  assert.deepEqual(reloads, [], 'no reload');

  // The racks' cards, in English; what is on a rack keeps its own words and digits.
  await click(byId('settings-tab-racks'));
  assert.equal(text(byId('rack-1-title')), 'Rack 1');
  assert.equal(byId('rack-1-clear').getAttribute('aria-label'), 'Empty Rack 1');
  assert.match(text(byId('rack-1-preview')), /نص منسوخ ١٢٣/u);
  assert.equal(byId('rack-1-kind').options[0].textContent, 'Normal');

  // Nothing of the interface left in Arabic: only the user's text, and the
  // language's own name.
  const visible = [...doc.querySelectorAll('#settings-window *')]
    .filter((node) => node.children.length === 0 && !node.closest('[hidden]'))
    .map((node) => node.textContent.trim())
    .filter((words) => ARABIC.test(words));
  assert.deepEqual(visible.filter((words) => words !== 'العربية' && !words.includes('نص منسوخ')), []);
});

test('back to Arabic, and a language changed elsewhere is followed on the next read', async () => {
  const { doc, byId, click, emit, saved } = await mount({ language: 'en' });
  assert.equal(doc.documentElement.dir, 'ltr', 'opens in the saved language');
  assert.equal(text(byId('settings-tab-general')), 'General');
  const [ar] = byId('language-segments').querySelectorAll('[role="radio"]');
  await click(ar);
  assert.equal(doc.documentElement.dir, 'rtl');
  assert.equal(text(byId('settings-tab-general')), 'عام');
  assert.equal(text(byId('hotkey-sub')), 'انقر على الاختصار ثم اضغط التركيبة الجديدة');

  // Rust changed it (a backup, the menu): the window reads it back and
  // follows. (`language-changed` itself is i18n.js's, tested with it.)
  saved().language = 'en';
  await emit('raff://changed');
  assert.equal(doc.documentElement.lang, 'en');
  assert.equal(text(byId('settings-tab-capture')), 'Capture');
});

test('the arrow keys follow the direction: ArrowRight goes on in English', async () => {
  const { dom, doc, byId } = await mount({ language: 'en' });
  const general = byId('settings-tab-general');
  general.focus();
  const press = (key) =>
    doc.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  press('ArrowRight');
  assert.equal(doc.activeElement, byId('settings-tab-capture'));
  press('ArrowLeft');
  assert.equal(doc.activeElement, general);
  press('ArrowLeft');
  assert.equal(doc.activeElement, byId('settings-tab-about'), 'wraps, past the hidden tab');
});

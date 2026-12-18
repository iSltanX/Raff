// «وضع العرض» في نافذة الإعدادات (تكامل الموجة 5): ما على الرفوف يُحجب في
// بطاقاتها، ومراجعة ملف الاستيراد لا تُعرض والشاشة مشتركة، وتُغلق إن كانت
// مفتوحة حين يبدأ الوضع، ويُنسى الملف المفتوح كما عند الإلغاء.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const settingsHtml = readFileSync(path.join(here, '../../src/settings.html'), 'utf8');

const MARK = 'ZXQ';
const SHORTCUTS = Array.from({ length: 9 }, (_, i) => ({ copy: `ctrl+alt+shift+${i + 1}`, paste: `ctrl+alt+${i + 1}` }));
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
  racks: { enabled: true, count: 2, shortcuts: SHORTCUTS },
};
const RACKS = {
  enabled: true,
  racks: [
    { n: 1, kind: 'normal', queued: 1, expiresAt: null, item: { kind: 'text', text: `${MARK} رمز الدخول`, sourceApp: `${MARK}App`, placedAt: 1, hasImage: false } },
    { n: 2, kind: 'normal', queued: 0, expiresAt: null, item: null },
  ],
};

const flush = async (times = 14) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const calls = [];
const handlers = new Map();
let nextInspect = null;

const dom = new JSDOM(settingsHtml, { url: 'http://localhost/settings.html' });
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
dom.window.__TAURI__ = {
  core: {
    invoke(command, args) {
      calls.push({ command, args });
      if (command === 'get_settings') {
        return Promise.resolve({ settings: structuredClone(SETTINGS), axTrusted: true, version: '5.0.1', captureAlive: true });
      }
      if (command === 'get_racks') return Promise.resolve(structuredClone(RACKS));
      if (command === 'presentation_state') return Promise.resolve(false);
      if (command === 'inspect_backup') return Promise.resolve(nextInspect);
      if (command === 'list_running_apps' || command === 'learning_summary') return Promise.resolve([]);
      if (command === 'consume_update_intent') return Promise.resolve(false);
      return Promise.resolve(null);
    },
  },
  event: {
    listen(event, handler) {
      handlers.set(event, handler);
      return Promise.resolve(() => handlers.delete(event));
    },
  },
};

await import('../../src/js/settings.js?presenting');
await flush();

const doc = dom.window.document;
const present = async (active) => {
  handlers.get('raff://presentation')?.({ payload: { active } });
  await flush();
};
const click = async (id) => {
  doc.getElementById(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await flush();
};
const racksText = () => doc.getElementById('racks-cards').textContent;
const discards = () => calls.filter((c) => c.command === 'discard_backup').length;
const plainFile = () => ({
  chosen: true,
  token: `file-${calls.length}`,
  encrypted: false,
  racksInFile: false,
  pinnedTotal: 2,
  pinned: [],
  settings: null,
});

test('Settings asks how the switch stands, and the stylesheet is loaded', () => {
  assert.ok(calls.some((c) => c.command === 'presentation_state'));
  assert.ok(doc.querySelector('link[href="css/presentation.css"]'));
});

test('the racks: content with the mode off, its kind alone while presenting, back after', async () => {
  await click('settings-tab-racks'); // the page reads what the racks hold when it opens
  assert.match(racksText(), new RegExp(MARK), 'drawn as always with the mode off');
  await present(true);
  assert.equal(doc.documentElement.hasAttribute('data-presenting'), true);
  assert.doesNotMatch(racksText(), new RegExp(MARK), 'neither the content nor its source app');
  assert.match(racksText(), /نص محجوب/u);
  await present(false);
  assert.match(racksText(), new RegExp(MARK));
});

test('import: the review open when the mode turns on closes, and the file is forgotten', async () => {
  nextInspect = plainFile();
  const before = discards();
  await click('import-backup');
  assert.equal(doc.getElementById('import-overlay').hidden, false, 'the review shows with the mode off');
  await present(true);
  assert.equal(doc.getElementById('import-overlay').hidden, true, 'closed the moment the screen is shared');
  assert.equal(discards(), before + 1, 'forgotten as on cancel');
  assert.equal(calls.some((c) => c.command === 'import_backup'), false, 'nothing imported');
  await present(false);
});

test('import while presenting: the review is never drawn, and the file is forgotten', async () => {
  await present(true);
  nextInspect = plainFile();
  const before = discards();
  await click('import-backup');
  assert.equal(doc.getElementById('import-overlay').hidden, true);
  assert.equal(discards(), before + 1);
  assert.match(doc.getElementById('backup-status').textContent, /محجوب في وضع العرض/u);
  await present(false);
});

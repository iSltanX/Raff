// «التحويلات» في الإعدادات (الميزة 07): تحويل جديد بخطوات مرتبة، يبدأ من
// مثال، ويُجرَّب على نص بالفرق، ويُحفظ باسم واختصار اختياري بأمر
// save_transforms؛ وتعطيل خطوة ونقلها وحذف التحويل بضغطتين، باللغتين.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { setLanguage } from '../../src/js/i18n.js';

const settingsHtml = readFileSync(new URL('../../src/settings.html', import.meta.url), 'utf8');
const flush = async (times = 16) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

setLanguage('ar');
let stored = [];
const calls = [];
const dom = new JSDOM(settingsHtml, { url: 'http://localhost/settings.html' });
dom.window.Element.prototype.scrollIntoView = () => {};
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
dom.window.__TAURI__ = {
  core: {
    invoke(command, args) {
      calls.push({ command, args: structuredClone(args) });
      if (command === 'get_settings') return Promise.resolve({ settings: { hotkey: 'shift+super+v', followSystem: true, historyLimit: 500 }, axTrusted: true });
      if (command === 'list_transforms') return Promise.resolve(structuredClone(stored));
      if (command === 'save_transforms') {
        stored = structuredClone(args.transforms);
        return Promise.resolve(structuredClone(stored));
      }
      if (command === 'list_running_apps' || command === 'learning_summary') return Promise.resolve([]);
      return Promise.resolve(null);
    },
  },
  event: { listen: () => Promise.resolve(() => {}) },
};
await import('../../src/js/settings.js?transforms-editor');
await flush();
const doc = dom.window.document;
const panel = doc.getElementById('settings-panel-transforms');
const tab = doc.getElementById('settings-tab-transforms');
const q = (selector) => panel.querySelector(selector);
const click = async (node) => {
  node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await flush();
};
const change = async (node, value) => {
  node.value = value;
  node.dispatchEvent(new dom.window.Event(node.tagName === 'TEXTAREA' || node.type === 'text' ? 'input' : 'change', { bubbles: true }));
  await flush();
};
const saves = () => calls.filter((c) => c.command === 'save_transforms');

test('the tab is shown, named, and opens its page', async () => {
  assert.equal(tab.hidden, false);
  assert.equal(tab.textContent.trim(), 'التحويلات');
  await click(tab);
  assert.equal(panel.hidden, false);
  assert.match(panel.textContent, /لا تحويلات بعد/u);
});

test('a new transform from «للنشر», tried on a text, saved with its shortcut', async () => {
  await click(q('[data-action="new"]'));
  assert.ok(q('.tf-editor'));
  await change(q('[data-field="preset"]'), 'publish');
  assert.equal(q('[data-field="name"]').value, 'للنشر');
  assert.deepEqual([...panel.querySelectorAll('.tf-step')].map((li) => li.dataset.step), ['tashkeel', 'tatweel', 'collapse-spaces']);
  await change(q('[data-field="sample"]'), 'كِتَــابٌ  جَدِيدٌ');
  const result = q('[data-field="result"]');
  assert.ok(result.querySelector('.tf-del'), 'the removals are shown');
  assert.ok(result.querySelector('.tf-ins'), 'and what replaces them');
  await change(q('[data-field="shortcut"]'), '1');
  await click(q('[data-action="save"]'));
  assert.equal(saves().length, 1);
  const [def] = saves()[0].args.transforms;
  assert.equal(def.name, 'للنشر');
  assert.equal(def.shortcut, 1);
  assert.deepEqual(def.steps, [
    { step: 'tashkeel', enabled: true },
    { step: 'tatweel', enabled: true },
    { step: 'collapse-spaces', enabled: true },
  ]);
  assert.equal(q('.tf-editor'), null, 'the editor closes on save');
  assert.match(q('.tf-list').textContent, /للنشر/u);
  assert.match(q('.tf-list').textContent, /⌃⌥1/u);
});

test('a step turned off and moved is saved so, and the try shows it', async () => {
  await click(q('.tf-list-item button'));
  const boxes = panel.querySelectorAll('.tf-step input[type="checkbox"]');
  boxes[0].checked = false;
  boxes[0].dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await flush();
  assert.ok(panel.querySelector('.tf-step').classList.contains('is-off'));
  await click(panel.querySelectorAll('.tf-step')[0].querySelector('[data-move="down"]'));
  assert.deepEqual([...panel.querySelectorAll('.tf-step')].map((li) => li.dataset.step), ['tatweel', 'tashkeel', 'collapse-spaces']);
  await click(q('[data-action="save"]'));
  assert.deepEqual(saves().at(-1).args.transforms[0].steps, [
    { step: 'tatweel', enabled: true },
    { step: 'tashkeel', enabled: false },
    { step: 'collapse-spaces', enabled: true },
  ]);
});

test('no name, no save: the reason is said where the keyboard is', async () => {
  const before = saves().length;
  await click(q('[data-action="new"]'));
  await change(q('[data-field="add"]'), 'latin-digits');
  await click(q('[data-action="add-step"]'));
  await click(q('[data-action="save"]'));
  assert.equal(saves().length, before);
  assert.equal(q('[data-field="error"]').textContent, 'اكتب اسمًا للتحويل.');
  assert.equal(q('[data-field="error"]').getAttribute('role'), 'alert');
  await change(q('[data-field="name"]'), 'للنشر');
  await click(q('[data-action="save"]'));
  assert.equal(q('[data-field="error"]').textContent, 'يوجد تحويل بهذا الاسم.');
  await click(q('[data-action="cancel"]'));
  assert.equal(q('.tf-editor'), null);
});

test('delete asks on the same button, then deletes', async () => {
  const before = saves().length;
  await click(q('.tf-list-item [data-action="delete"]'));
  assert.equal(saves().length, before, 'the first press only asks');
  assert.equal(q('.tf-list-item [data-action="delete"]').textContent, 'تأكيد الحذف');
  await click(q('.tf-list-item [data-action="delete"]'));
  assert.deepEqual(saves().at(-1).args.transforms, []);
  assert.equal(q('.tf-list'), null);
});

test('in English, the tab and the editor speak English', async () => {
  setLanguage('en');
  await flush();
  assert.equal(tab.textContent.trim(), 'Transforms');
  assert.match(panel.textContent, /Custom transforms/u);
  await click(q('[data-action="new"]'));
  assert.match(q('.tf-editor').textContent, /New transform/u);
  const options = [...q('[data-field="preset"]').options].map((o) => o.textContent);
  assert.deepEqual(options, ['No steps', 'For publishing', 'For messages', 'From books']);
  setLanguage('ar');
  await flush();
});

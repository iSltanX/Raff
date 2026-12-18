// Nothing is saved before «ابدأ الحفظ»: the welcome asks first, and «لاحقًا»
// keeps it off. And رفّ is an accessory app — no Dock icon, no ⌘Tab — so a
// window that closes without naming ⇧⌘V leaves the user with no way back in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const firstrunHtml = readFileSync(path.join(here, '../src/firstrun.html'), 'utf8');

const SETTINGS = {
  hotkey: 'shift+super+v',
  launchAtLogin: false,
  historyLimit: 500,
  captureEnabled: false,
  respectConcealed: true,
  excludedApps: [],
  learningEnabled: true,
  firstRunShown: false,
  appearance: 'light',
  followSystem: true,
};

const flush = async (times = 12) => {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

async function mount(query, settings = SETTINGS) {
  const calls = [];
  const dom = new JSDOM(firstrunHtml, { url: 'http://localhost/firstrun.html' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  dom.window.__TAURI__ = {
    core: {
      invoke(command, args) {
        calls.push({ command, args });
        if (command === 'get_settings') {
          return Promise.resolve({
            settings: structuredClone(settings),
            axTrusted: false,
            version: '5.0.1',
            captureAlive: true,
          });
        }
        if (command === 'ax_status') return Promise.resolve(false);
        return Promise.resolve(null);
      },
    },
    event: { listen: () => Promise.resolve(() => {}) },
  };
  await import(`../src/js/firstrun.js?${query}`);
  await flush();
  return { dom, calls };
}

const click = (dom, el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));

const answers = (calls) => calls.filter((call) => call.command === 'answer_capture_consent').map((call) => call.args);
const saves = (calls) => calls.filter((call) => call.command === 'update_settings');

test('first run: «لاحقًا» keeps saving off', async (t) => {
  const { dom, calls } = await mount('consent-later');
  const doc = dom.window.document;

  await t.test('the window asks before anything is saved', () => {
    assert.match(doc.body.textContent, /لا يبدأ الحفظ قبل أن تبدأه أنت/u);
    assert.equal(doc.getElementById('capture-accept').textContent.trim(), 'ابدأ الحفظ');
    assert.equal(doc.getElementById('try-samples').textContent.trim(), 'جرّب بأمثلة');
    assert.equal(doc.getElementById('capture-decline').textContent.trim(), 'لاحقًا');
    assert.equal(doc.getElementById('saving-line').hidden, true);
    assert.deepEqual(answers(calls), [], 'opening the welcome answers nothing');
  });

  await t.test('«لاحقًا» is kept as a no, and writes no other setting', async () => {
    click(dom, doc.getElementById('capture-decline'));
    await flush();
    assert.deepEqual(answers(calls), [{ start: false }]);
    assert.deepEqual(saves(calls), []);
    assert.equal(doc.getElementById('step-open').hidden, false, 'and the way in comes next');
  });

  await t.test('then the optional permission step, which can be skipped', async () => {
    click(dom, doc.getElementById('next'));
    assert.equal(doc.getElementById('step-permission').hidden, false);
    assert.match(doc.getElementById('step-permission').textContent, /اختياري/u);
    click(dom, doc.getElementById('later'));
    await flush();
  });

  await t.test('then it teaches the way back in, and says saving is off', () => {
    const done = doc.getElementById('completion');
    assert.equal(done.hidden, false);
    assert.match(done.textContent, /⇧⌘V/u);
    assert.match(done.textContent, /شريط القوائم/u);
    assert.match(done.textContent, /الحفظ: متوقف/u);
    assert.ok(doc.getElementById('open-raff'), 'and offers to open رفّ right now');
    assert.notEqual(
      done.closest('.privacy-note'),
      done,
      'kept clear of the permission explanation, which it is not about'
    );
  });
});

test('first run: «ابدأ الحفظ» is kept as a yes and lands on the completion state', async () => {
  const { dom, calls } = await mount('consent-yes');
  const doc = dom.window.document;

  click(dom, doc.getElementById('capture-accept'));
  await flush();
  click(dom, doc.getElementById('next'));
  click(dom, doc.getElementById('later'));
  await flush();

  assert.deepEqual(answers(calls), [{ start: true }]);
  assert.deepEqual(saves(calls), []);
  const done = doc.getElementById('completion');
  assert.equal(done.hidden, false);
  assert.match(done.textContent, /⇧⌘V/u);
  assert.match(done.textContent, /الحفظ: يعمل/u);
});

test('an install already saving is told so, and offered to stop', async () => {
  const { dom, calls } = await mount('consent-already-on', { ...SETTINGS, captureEnabled: true });
  const doc = dom.window.document;

  assert.equal(doc.getElementById('saving-line').hidden, false);
  assert.equal(doc.getElementById('capture-decline').textContent.trim(), 'أوقف الحفظ');
  click(dom, doc.getElementById('capture-decline'));
  await flush();
  assert.deepEqual(answers(calls), [{ start: false }]);
});

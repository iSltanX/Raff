// The welcome window asks two independent things: whether رفّ may save,
// and — optionally — whether it may paste for you. Neither answer may be taken
// as the other, and a failed answer may not be reported as a finished setup.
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
  retentionDays: 0,
};

const settle = async (times = 6) => {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
};

function fakeTimers(window) {
  let nextId = 1;
  const scheduled = new Map();
  window.setTimeout = (callback, delay = 0) => {
    const id = nextId;
    nextId += 1;
    scheduled.set(id, { callback, delay });
    return id;
  };
  window.clearTimeout = (id) => scheduled.delete(id);
  return {
    pending: () => scheduled.size,
    async drain(limit = 12) {
      for (let step = 0; step < limit && scheduled.size > 0; step += 1) {
        const [id, timer] = scheduled.entries().next().value;
        scheduled.delete(id);
        timer.callback();
        await settle();
      }
    },
  };
}

async function mount(query, { axGranted = false, saveFails = false, saving = false, ax = () => axGranted } = {}) {
  const calls = [];
  const dom = new JSDOM(firstrunHtml, { url: 'http://localhost/firstrun.html' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const timers = fakeTimers(dom.window);
  const invoke = (command, args) => {
    calls.push({ command, args });
    if (command === 'ax_status') return Promise.resolve(ax());
    if (command === 'get_settings') {
      return Promise.resolve({
        settings: { ...SETTINGS, captureEnabled: saving },
        axTrusted: axGranted,
        version: '5.1.0',
        captureAlive: true,
      });
    }
    if (command === 'answer_capture_consent' && saveFails) {
      return Promise.reject('raff/save-failed');
    }
    return Promise.resolve(null);
  };
  dom.window.__TAURI__ = {
    core: { invoke },
    event: { listen: () => Promise.resolve(() => {}) },
  };
  await import(`../src/js/firstrun.js?${query}`);
  await settle();
  return { dom, calls, timers };
}

const finished = (calls) => calls.filter((call) => call.command === 'firstrun_done').length;
const answers = (calls) => calls.filter((call) => call.command === 'answer_capture_consent').map((call) => call.args.start);

test('a permission granted before the welcome does not skip the capture decision', async () => {
  const { dom, calls, timers } = await mount('gap-pregranted', { axGranted: true });
  await timers.drain();

  assert.equal(finished(calls), 0, 'the window must not close itself before capture is answered');
  assert.deepEqual(answers(calls), [], 'and nothing answered the question for the user');
  assert.equal(calls.filter((call) => call.command === 'update_settings').length, 0);
  assert.equal(dom.window.document.getElementById('completion').hidden, true, 'nor jumped to «جاهز»');
});

test('granting the permission mid-welcome does not answer the capture question', async () => {
  let granted = false;
  const { dom, calls, timers } = await mount('gap-granted-later', { ax: () => granted });
  await timers.drain(2);
  assert.equal(finished(calls), 0, 'nothing granted yet');

  granted = true;
  await timers.drain();

  assert.equal(finished(calls), 0, 'a granted permission is not a capture decision');
  assert.equal(dom.window.document.getElementById('completion').hidden, true);
});

test('a failed «أوقف الحفظ» does not announce that رفّ is ready', async () => {
  const { dom, calls } = await mount('gap-stop-fails', { saveFails: true, saving: true });
  const doc = dom.window.document;

  doc.getElementById('capture-decline').click();
  await settle(12);

  assert.deepEqual(answers(calls), [false], 'the stop was attempted');
  assert.equal(doc.getElementById('completion').hidden, true, '«رفّ جاهز» is not shown');
  assert.equal(doc.getElementById('step-idea').hidden, false, 'the question stays answerable');
  assert.equal(doc.getElementById('capture-decline').disabled, false, 'and can be retried');
  const error = doc.getElementById('capture-error');
  assert.equal(error.hidden, false, 'the failure is said');
  assert.ok(/لم يُحفظ قرارك/u.test(error.textContent), 'in the words of what did not happen');
  assert.ok(/ما زال يحفظ/u.test(error.textContent), 'and plainly: رفّ is still saving');
});

test('a failed «ابدأ الحفظ» says nothing is being saved', async () => {
  const { dom } = await mount('gap-start-fails', { saveFails: true });
  const doc = dom.window.document;

  doc.getElementById('capture-accept').click();
  await settle(12);

  assert.equal(doc.getElementById('step-idea').hidden, false, 'no step past an unsaved answer');
  assert.match(doc.getElementById('capture-error').textContent, /لا يحفظ شيئًا/u);
  assert.equal(doc.getElementById('capture-accept').disabled, false);
});

test('the welcome does not present the optional permission as a requirement', async () => {
  const { dom } = await mount('gap-optional');
  const doc = dom.window.document;
  const heading = doc.querySelector('h1')?.textContent ?? '';
  assert.ok(heading && !/يحتاج إذنًا/u.test(heading), `heading: ${heading}`);
  assert.match(doc.getElementById('step-permission').textContent, /اختياري/u, 'the permission is named optional');
});

test('changing your mind after «لاحقًا» turns saving on', async () => {
  const { dom, calls } = await mount('gap-change-mind');
  const doc = dom.window.document;

  doc.getElementById('capture-decline').click();
  await settle(12);
  assert.deepEqual(answers(calls), [false], '«لاحقًا» is kept');

  doc.getElementById('back').click();
  assert.equal(doc.getElementById('step-idea').hidden, false, 'the question can be revisited');
  doc.getElementById('capture-accept').click();
  await settle(12);
  assert.deepEqual(answers(calls), [false, true]);
  assert.equal(
    calls.filter((call) => call.command === 'update_settings').length,
    0,
    'the answer is its own command: no other setting goes with it (H6)'
  );

  doc.getElementById('back').click();
  assert.equal(doc.getElementById('capture-decline').textContent.trim(), 'أوقف الحفظ', 'what «no» means now');
});

test('the summary follows a permission granted while it is on screen', async () => {
  let granted = false;
  const { dom, timers } = await mount('gap-summary-live', { ax: () => granted });
  const doc = dom.window.document;
  await timers.drain(1);

  doc.getElementById('capture-accept').click();
  await settle(12);
  doc.getElementById('later').click();
  const summary = () => doc.getElementById('completion-summary').textContent;
  assert.ok(/اللصق التلقائي: غير مفعّل/u.test(summary()), 'not granted yet');

  granted = true;
  await timers.drain(2);
  assert.ok(/اللصق التلقائي: مفعّل/u.test(summary()), 'the line updates without leaving the step');
});

// Nothing is saved before «ابدأ الحفظ». The rule itself lives in Rust and is
// tested there (consent.rs, monitor.rs: a new install keeps only what is
// copied after the yes; an update leaves capture off where it was off). Here:
// the welcome sends that yes from an explicit press alone, and the trial
// touches nothing but its own page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../..', file), 'utf8');
const firstrunHtml = read('src/firstrun.html');

const settle = async (times = 12) => {
  for (let index = 0; index < times; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** A new install as Rust holds it: a copy is kept only while capture is on. */
function install({ captureEnabled = false } = {}) {
  const calls = [];
  const state = { settings: { captureEnabled, firstRunShown: false, language: 'ar' }, history: [] };
  return {
    calls,
    state,
    copy(text) {
      if (state.settings.captureEnabled) state.history.push(text);
    },
    invoke(command, args) {
      calls.push({ command, args });
      if (command === 'get_settings') {
        return Promise.resolve({ settings: structuredClone(state.settings), axTrusted: false });
      }
      if (command === 'ax_status') return Promise.resolve(false);
      if (command === 'answer_capture_consent') state.settings.captureEnabled = args.start;
      return Promise.resolve(null);
    },
  };
}

async function open(backend, query) {
  const dom = new JSDOM(firstrunHtml, { url: 'http://localhost/firstrun.html' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  dom.window.__TAURI__ = {
    core: { invoke: backend.invoke },
    event: { listen: () => Promise.resolve(() => {}) },
  };
  await import(`../../src/js/firstrun.js?${query}`);
  await settle();
  return dom.window.document;
}

/** Every command that reads the state is harmless; anything else writes. */
const writes = (calls) => calls.map((c) => c.command).filter((c) => !['get_settings', 'ax_status'].includes(c));

test('copies before the welcome, during the trial and after reopening are not kept; the first after the yes is', async () => {
  const backend = install();
  backend.copy('before the welcome');

  let doc = await open(backend, 'consent-first-open');
  doc.getElementById('try-samples').click();
  assert.equal(doc.getElementById('step-trial').hidden, false);
  doc.querySelector('.trial-item').click();
  backend.copy('during the trial');
  assert.deepEqual(writes(backend.calls), [], 'the trial calls nothing that writes');

  // The window closed without an answer, then opened again.
  doc = await open(backend, 'consent-reopened');
  backend.copy('after reopening');
  assert.deepEqual(writes(backend.calls), [], 'closing and opening answer nothing');
  assert.deepEqual(backend.state.history, [], 'the history is empty');

  doc.getElementById('capture-accept').click();
  await settle();
  backend.copy('the third copy');
  assert.deepEqual(backend.state.history, ['the third copy']);
});

test('«لاحقًا» leaves saving off', async () => {
  const backend = install();
  const doc = await open(backend, 'consent-declined');
  doc.getElementById('capture-decline').click();
  await settle();
  backend.copy('after «لاحقًا»');
  assert.deepEqual(backend.state.history, []);
  assert.deepEqual(writes(backend.calls), ['answer_capture_consent']);
});

test('the trial is its own made-up rows: searched, pasted into the page, never the history', async () => {
  const backend = install();
  const doc = await open(backend, 'consent-trial');
  doc.getElementById('try-samples').click();

  assert.equal(doc.querySelectorAll('.trial-item').length, 4);
  assert.equal(doc.querySelectorAll('.trial-section').length, 2, 'pinned and recent');

  const search = doc.getElementById('trial-search');
  search.value = 'لا يوجد مثله';
  search.dispatchEvent(new doc.defaultView.Event('input'));
  assert.equal(doc.querySelectorAll('.trial-item').length, 0);
  assert.equal(doc.getElementById('trial-none').hidden, false);

  search.value = '';
  search.dispatchEvent(new doc.defaultView.Event('input'));
  const row = doc.querySelector('.trial-item');
  row.click();
  assert.equal(doc.getElementById('trial-pasted').textContent, row.textContent);
  assert.equal(doc.getElementById('trial-hint').hidden, true);
  assert.deepEqual(writes(backend.calls), []);

  doc.getElementById('trial-back').click();
  assert.equal(doc.getElementById('step-idea').hidden, false);
});

test('choosing a language saves the language alone and answers nothing about saving', async () => {
  const backend = install();
  const doc = await open(backend, 'consent-language');
  doc.querySelector('.language-option[data-lang="en"]').click();
  await settle();

  assert.deepEqual(
    backend.calls.filter((c) => c.command === 'update_settings').map((c) => c.args.settings),
    [{ language: 'en' }]
  );
  assert.equal(doc.getElementById('capture-accept').textContent, 'Start saving');
  assert.equal(doc.querySelector('.language-option[data-lang="en"]').getAttribute('aria-checked'), 'true');
  assert.deepEqual(writes(backend.calls), ['update_settings']);
});

test('the answer is the welcome window’s alone, and a new install starts off', () => {
  assert.match(read('src-tauri/src/access.rs'), /\("answer_capture_consent", &\["firstrun"\]\)/u);
  const storage = read('src-tauri/src/storage.rs');
  assert.match(storage, /capture_enabled: false/u);
  assert.match(storage, /serde\(default = "crate::consent::capture_when_absent"\)/u, 'an older file is not a new install');
});

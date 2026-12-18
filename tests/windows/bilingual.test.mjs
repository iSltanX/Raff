// The six secondary windows in both languages: every word comes from
// locales/*/windows.json, and a change of language says the page again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { setLanguage } from '../../src/js/i18n.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../..', file), 'utf8');
const catalog = {
  ar: { ...JSON.parse(read('src/locales/ar/windows.json')) },
  en: { ...JSON.parse(read('src/locales/en/windows.json')) },
};
const ARABIC = /[\u0621-\u064A]/u;

const settle = async (times = 12) => {
  for (let index = 0; index < times; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const ANSWERS = {
  get_settings: { settings: { captureEnabled: false }, version: '6.0.1', axTrusted: false },
  ax_status: false,
};

/** Loads a window's page and script. `bridge: false` is the browser preview. */
async function mount(name, { bridge = true } = {}) {
  setLanguage('ar');
  const dom = new JSDOM(read(`src/${name}.html`), { url: `http://localhost/${name}.html` });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  dom.window.matchMedia = () => ({ matches: false, addEventListener: () => {} });
  if (bridge) {
    dom.window.__TAURI__ = {
      core: { invoke: (command) => Promise.resolve(structuredClone(ANSWERS[command] ?? null)) },
      event: { listen: () => Promise.resolve(() => {}) },
    };
  }
  await import(`../../src/js/${name}.js?bilingual`);
  await settle();
  return dom.window.document;
}

/** What is read or heard on the page, leaving out what is written in its own
 * language on purpose: each language's name, and the chooser's «اللغة /
 * Language», which is found by someone who reads either. */
function words(doc) {
  const body = doc.body.cloneNode(true);
  for (const own of body.querySelectorAll('[lang], script, #language-label')) own.remove();
  const attributes = [...body.querySelectorAll('[aria-label], [placeholder], [title], [alt]')].flatMap((node) =>
    ['aria-label', 'placeholder', 'title', 'alt'].map((a) => node.getAttribute(a) ?? '')
  );
  return [body.textContent, ...attributes].join('\n');
}

const WINDOWS = ['firstrun', 'about', 'update', 'report', 'hud', 'switcher'];

for (const name of WINDOWS) {
  test(`${name}: every key it names is in both catalogs`, () => {
    const keys = new Set([
      ...[...read(`src/${name}.html`).matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/gu)].map((m) => m[1]),
      ...[...read(`src/js/${name}.js`).matchAll(/['"](windows\.[a-z0-9_.]+)['"]/gu)].map((m) => m[1]),
    ]);
    for (const key of keys) {
      for (const lang of ['ar', 'en']) assert.ok(catalog[lang][key], `${lang}: ${key}`);
    }
  });

  test(`${name}: Arabic, then English, then Arabic again`, async () => {
    // The HUD and the switcher draw only what Rust sends; their own words are
    // the browser preview's and the fixed ones.
    const doc = await mount(name, { bridge: !['hud', 'switcher'].includes(name) });
    assert.match(words(doc), ARABIC);
    assert.doesNotMatch(words(doc), /windows\./u, 'no key left unsaid');

    setLanguage('en');
    await settle();
    // The HUD is told its words once, already in the language (hud.rs).
    if (name !== 'hud') {
      const said = words(doc);
      const left = said.split('\n').filter((line) => ARABIC.test(line));
      assert.deepEqual(left.map((line) => line.trim()), [], 'no Arabic left in the English page');
      assert.doesNotMatch(said, /windows\./u);
    }

    setLanguage('ar');
    await settle();
    assert.match(words(doc), ARABIC);
  });
}

test('in English the arrows read left to right in the switcher', async () => {
  const { keyFor } = await import('../../src/js/switcher.js?bilingual');
  setLanguage('en');
  assert.equal(keyFor({ code: 'ArrowRight' }).key, 'next');
  assert.equal(keyFor({ code: 'ArrowLeft' }).key, 'previous');
  setLanguage('ar');
  assert.equal(keyFor({ code: 'ArrowLeft' }).key, 'next');
});

test('in English the report kinds follow the arrows left to right', async () => {
  const dom = new JSDOM(read('src/report.html'), { url: 'http://localhost/report.html' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  dom.window.__TAURI__ = {
    core: { invoke: () => Promise.resolve(null) },
    event: { listen: () => Promise.resolve(() => {}) },
  };
  setLanguage('en');
  await import('../../src/js/report.js?bilingual-arrows');
  const doc = dom.window.document;
  const [bug, crash] = doc.querySelectorAll('.kind');
  bug.focus();
  bug.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.equal(crash.getAttribute('aria-checked'), 'true');
  assert.equal(crash.textContent, 'Crash');
  setLanguage('ar');
  assert.equal(crash.textContent, 'تعطّل');
});

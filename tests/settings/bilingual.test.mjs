// Settings in both languages (i18n-contract §4–§6): every text the window
// shows comes from `src/locales/{ar,en}/settings.json`; none is written in
// its markup or code any more (the baseline for them is zero); the two
// catalogs hold the same keys; and the page mirrors in English rather than
// assuming right to left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { arabicLines } from '../../scripts/i18n-check.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const catalog = (lang) => JSON.parse(read(`src/locales/${lang}/settings.json`));
const ar = catalog('ar');
const en = catalog('en');
const modules = readdirSync(path.join(root, 'src/js/settings')).map((file) => `src/js/settings/${file}`);

test('no Arabic text is written in the window’s markup or code: the baseline is zero', () => {
  for (const file of ['src/settings.html', 'src/js/settings.js', ...modules]) {
    assert.equal(arabicLines(file, read(file)), 0, `${file} still writes Arabic text`);
  }
  const baseline = JSON.parse(read('scripts/i18n-baseline.json')).files;
  for (const file of ['src/settings.html', 'src/js/settings.js', ...modules]) {
    assert.equal(baseline[file] ?? 0, 0, `${file} has no allowance left`);
  }
});

test('every key the window names is in both catalogs, and the catalogs agree', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ar).sort());
  const html = read('src/settings.html');
  const named = [
    ...[...html.matchAll(/data-i18n="([^"]+)"/gu)].map((m) => m[1]),
    ...[...html.matchAll(/data-i18n-attr="([^"]+)"/gu)].flatMap((m) => m[1].split(';').map((pair) => pair.split(':')[1])),
  ];
  for (const file of ['src/js/settings.js', ...modules]) {
    for (const m of read(file).matchAll(/t\(\s*'(settings\.[\w.-]+)'/gu)) named.push(m[1]);
  }
  assert.ok(named.length > 150, `read ${named.length} keys`);
  for (const key of named) {
    assert.ok(key in ar, `${key} has no Arabic`);
    assert.ok(key in en, `${key} has no English`);
  }
});

test('the English is its own product wording, not the Arabic left in place', () => {
  const ARABIC = /[\u0620-\u064a]/u;
  // The language's own name and the option's bilingual name are the two
  // English values that carry Arabic on purpose.
  const allowed = new Set(['settings.language.ar', 'settings.general.language']);
  for (const [key, value] of Object.entries(en)) {
    const texts = typeof value === 'string' ? [value] : Object.values(value);
    if (!allowed.has(key)) assert.ok(!texts.some((text) => ARABIC.test(text)), `${key} in English: ${texts[0]}`);
  }
  assert.equal(ar['settings.general.language'], 'اللغة / Language');
  assert.equal(en['settings.language.ar'], 'العربية');
  assert.equal(en['settings.language.en'], 'English');
});

test('numbers the window makes are counted in 123 digits, in both languages', () => {
  for (const value of [...Object.values(ar), ...Object.values(en)]) {
    const texts = typeof value === 'string' ? [value] : Object.values(value);
    for (const text of texts) assert.doesNotMatch(text, /[\u0660-\u0669\u06f0-\u06f9]/u, text);
  }
});

test('the page mirrors in English: no side is assumed', () => {
  const css = read('src/settings.css');
  assert.doesNotMatch(css, /^\s*(left|right):/mu, 'a physical side; use inset-inline');
  assert.doesNotMatch(css, /padding:\s*0 var\(--space-12\) 0 32px/u);
  assert.match(css, /\[dir='ltr'\] \.switch\[aria-checked='true'\] \.switch-knob \{\s*transform: translateX\(16px\);/u);
  assert.match(css, /\.switch-knob \{[^}]*inset-inline-start: 2px;/u);
  assert.match(css, /\.select-wrap::after \{[^}]*inset-inline-end: var\(--space-8\);/u);
  assert.match(css, /\.hotkey-badge\.recording \{[^}]*direction: inherit;/u);
});

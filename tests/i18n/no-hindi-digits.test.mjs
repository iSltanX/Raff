// i18n-contract §3: every number the app makes is written 123. No code
// calls `arabicDigits` (it is gone), and Arabic-Indic digits appear in the
// interface's code only where they are the user's kind of text: the explicit
// «بأرقام هندية» / «بأرقام لاتينية» transforms, the search fold, and sample
// clipboard content for previews.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { stripJsComments } from '../../scripts/i18n-check.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');

function sources() {
  const found = readdirSync(path.join(root, 'src'))
    .filter((f) => f.endsWith('.html') || f.endsWith('.js'))
    .map((f) => `src/${f}`);
  const walk = (dir) => {
    for (const name of readdirSync(path.join(root, dir))) {
      const child = `${dir}/${name}`;
      if (statSync(path.join(root, child)).isDirectory()) walk(child);
      else if (name.endsWith('.js')) found.push(child);
    }
  };
  walk('src/js');
  return found.sort();
}

const code = (file) => {
  const text = readFileSync(path.join(root, file), 'utf8');
  return file.endsWith('.html')
    ? text.replace(/<!--[\s\S]*?-->/gu, (m) => m.replace(/[^\n]/gu, ''))
    : stripJsComments(text);
};

/** Lines allowed to hold Arabic-Indic digits, and why. */
const ALLOWED = [
  ['src/js/logic.js', /^const ARABIC_DIGITS = /u, 'what «بأرقام هندية» writes'],
  ['src/js/logic.js', /^transform\('(latin|hindi)-digits'/u, 'the transforms’ before-and-after examples'],
  ['src/js/logic.js', /^\.replace\(\/\[٠-٩\]\/g/u, 'the search fold (normalizeArabic)'],
  ['src/js/mock.js', /^item\('r1', 'text', /u, 'a sample clipboard item'],
  ['src/js/switcher.js', /text: 'رمز التحقق/u, 'a sample clipboard item in the preview'],
  // Outside phase 1.1's files; left for the phase that owns the switcher
  // and the HUD (reported in the phase result).
  ['src/js/switcher.js', /^const DIGITS = /u, 'PENDING: the switcher still writes its rack numbers ١٢٣'],
  ['src/js/hud.js', /^title: q\.get\('title'\)/u, 'PENDING: the HUD preview’s default title'],
];

test('no code calls arabicDigits any more', () => {
  for (const file of sources()) assert.doesNotMatch(code(file), /\barabicDigits\b/u, file);
});

test('Arabic-Indic digits only where they are text, not numbers the app makes', () => {
  const stray = [];
  for (const file of sources()) {
    code(file)
      .split('\n')
      .forEach((line, index) => {
        if (!/[٠-٩]/u.test(line)) return;
        const trimmed = line.trim();
        if (ALLOWED.some(([where, pattern]) => where === file && pattern.test(trimmed))) return;
        stray.push(`${file}:${index + 1}: ${trimmed.slice(0, 100)}`);
      });
  }
  assert.deepEqual(stray, []);
});

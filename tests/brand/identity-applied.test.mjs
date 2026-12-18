// The approved identity applied to the app (phase 3.3): the ramps in
// tokens.css are tokens.json's, and About and the welcome draw the word of the
// interface language, swapped live.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { setLanguage } from '../../src/js/i18n.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../..', file), 'utf8');
const tokens = read('src/tokens.css');
const json = JSON.parse(read('docs/brand/tokens.json'));
const steps = Object.entries(json.ramps).flatMap(([family, ramp]) =>
  Object.entries(ramp).map(([step, value]) => [`--${family}-${step}`, value]),
);

test('every step of tokens.json is in tokens.css: hex for macOS 12, OKLCH where understood', () => {
  const start = tokens.indexOf('@supports (color: oklch(0% 0 0))');
  assert.ok(start > 0);
  const supports = tokens.slice(start, tokens.indexOf('\n}', start));
  const fallback = tokens.slice(0, start);
  for (const [name, { hex, oklch }] of steps) {
    assert.ok(fallback.includes(`  ${name}: ${hex};`), `${name} ${hex}`);
    assert.ok(supports.includes(`    ${name}: ${oklch};`), `${name} ${oklch}`);
  }
  assert.doesNotMatch(fallback.replace(/\/\*[\s\S]*?\*\//gu, ''), /:\s*oklch\(/u, 'no oklch() outside @supports');
});

const source = (file) =>
  [...read(`docs/brand/assets/${file}`).matchAll(/<path data-src="([^"]+)" d="([^"]+)"/gu)].map((m) => ({ key: m[1], d: m[2] }));

for (const page of ['about.html', 'firstrun.html']) {
  test(`${page}: the word is the approved one, Arabic or English with the language`, () => {
    const dom = new JSDOM(read(`src/${page}`));
    const doc = dom.window.document;
    const style = doc.createElement('style');
    style.textContent = tokens;
    doc.head.append(style);
    const mark = doc.querySelector('.wordmark');
    const ar = mark.querySelector('.wordmark-ar');
    const en = mark.querySelector('.wordmark-en');

    const letters = source('ar-color.svg');
    const [base, shadda] = ar.querySelectorAll('path');
    assert.equal(base.getAttribute('d'), letters.filter((l) => l.key !== 'ar:shadda').map((l) => l.d).join(' '));
    assert.equal(shadda.getAttribute('d'), letters.find((l) => l.key === 'ar:shadda').d);
    assert.equal(en.querySelector('path').getAttribute('d'), source('en-color.svg').map((l) => l.d).join(' '));
    assert.equal(en.querySelector('.mark-card'), null, 'the English is ink alone');

    const shown = () => [ar, en].map((el) => dom.window.getComputedStyle(el).display !== 'none');
    const previous = globalThis.document;
    globalThis.document = doc;
    try {
      setLanguage('en');
      assert.deepEqual(shown(), [false, true]);
      setLanguage('ar');
      assert.deepEqual(shown(), [true, false]);
    } finally {
      globalThis.document = previous;
    }
  });
}

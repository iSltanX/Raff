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

const letters = source('ar-color.svg');
const enPath = source('en-color.svg').map((l) => l.d).join(' ');

/** The page in JSDOM with tokens.css, and a way to switch its language. */
function mount(page) {
  const dom = new JSDOM(read(`src/${page}`));
  const doc = dom.window.document;
  const style = doc.createElement('style');
  style.textContent = tokens;
  doc.head.append(style);
  const shown = (el) => dom.window.getComputedStyle(el).display !== 'none';
  const inLanguage = (lang, check) => {
    const previous = globalThis.document;
    globalThis.document = doc;
    try {
      setLanguage(lang);
      check();
    } finally {
      setLanguage('ar');
      globalThis.document = previous;
    }
  };
  return { doc, shown, inLanguage };
}

test('the welcome splash, where the word stands alone, draws it in the language', () => {
  const { doc, shown, inLanguage } = mount('firstrun.html');
  const mark = doc.querySelector('#splash .wordmark');
  const ar = mark.querySelector('.wordmark-ar');
  const en = mark.querySelector('.wordmark-en');
  const [base, shadda] = ar.querySelectorAll('path');
  assert.equal(base.getAttribute('d'), letters.filter((l) => l.key !== 'ar:shadda').map((l) => l.d).join(' '));
  assert.equal(shadda.getAttribute('d'), letters.find((l) => l.key === 'ar:shadda').d);
  assert.equal(en.querySelector('path').getAttribute('d'), enPath);
  assert.equal(en.querySelector('.mark-card'), null, 'the English is ink alone');
  assert.equal(mark.classList.contains('with-icon'), false);
  inLanguage('en', () => assert.deepEqual([shown(ar), shown(en)], [false, true]));
  inLanguage('ar', () => assert.deepEqual([shown(ar), shown(en)], [true, false]));
});

// BRAND §8: beside the app icon, Arabic shows the icon alone (the word is on
// it); English adds «Raff», smaller, after it.
for (const page of ['about.html', 'settings.html']) {
  test(`${page}: with the icon, the Arabic word is the icon's own and «Raff» follows in English`, () => {
    const { doc, shown, inLanguage } = mount(page);
    const marks = [...doc.querySelectorAll('.wordmark')];
    assert.equal(marks.length, 1);
    const [mark] = marks;
    assert.ok(mark.classList.contains('with-icon'));
    assert.equal(mark.querySelector('.wordmark-ar'), null, 'no Arabic word beside the icon');
    assert.equal(mark.querySelector('.wordmark-en path').getAttribute('d'), enPath);
    const heading = mark.closest('h1, h2');
    assert.ok(heading?.querySelector('.sr-only[data-i18n]'), 'the name is still read as the heading');
    assert.ok(heading.parentElement.parentElement.querySelector('img[src="assets/app-icon.png"]') ||
      heading.parentElement.querySelector('img[src="assets/app-icon.png"]'), 'next to the icon');
    inLanguage('ar', () => assert.equal(shown(mark), false));
    inLanguage('en', () => assert.equal(shown(mark), true));
  });
}

test('the word beside the icon is 14 px, about 40% under its earlier 24', () => {
  const rule = tokens.match(/\.wordmark\.with-icon \{([^}]*)\}/u)[1];
  assert.match(rule, /height: 14px;/u);
});

test('in light, the app icon has a 1px edge that is its plate\'s own outline; in dark, none', async () => {
  const { squirclePath } = await import('../../scripts/brand-geometry.mjs');
  const light = tokens.match(/:root \{[\s\S]*?--icon-edge: url\("data:image\/svg\+xml,([^"]+)"\);/u)?.[1];
  assert.ok(light, 'a light edge');
  assert.ok(light.includes(`d='${squirclePath(100, 100, 824, 185.4)}'`), 'drawn on the plate\'s own path');
  assert.match(light, /stroke='%23ced5d5'/u, 'neutral 200');
  assert.match(tokens, /:root\[data-appearance='dark'\] \{[^}]*--icon-edge: none;/u);
  assert.match(tokens, /img\[src='assets\/app-icon\.png'\] \{\s*background: var\(--icon-edge\)/u);
});

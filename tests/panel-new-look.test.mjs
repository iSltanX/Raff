// المرحلة ٧: مظهر اللوحة الجديدة من الأنماط نفسها.
// - Inter للاتيني وحده عبر unicode-range، والعربي ومسافاته وعلامتا «» لـAlmarai.
// - الأصفر رمز جديد في tokens.css بالوضعين، والنص عليه بالحبر بتباين AA.
// - ⌘1–9 ظاهرة بـ--ink-3، والصف المحدّد بحدّ فيروزي كامل لا بشريط جانبي.
// - رمز الإعدادات ترس، لا منزلقات توحي بالتصفية (التقرير §٧.١).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '..', file), 'utf8');
const panel = read('src/panel.css');
const tokens = read('src/tokens.css');

const LIGHT = ':root {';
const DARK = ":root[data-appearance='dark'] {";
const token = (scope, name) => {
  const start = tokens.indexOf(scope);
  const block = tokens.slice(start, tokens.indexOf('\n}', start));
  return block.match(new RegExp(`${name}:\\s*([^;]+);`, 'u'))?.[1].trim();
};
const rule = (selector) => {
  const escaped = selector.replace(/[.[\]()*+?^$|\\]/gu, '\\$&');
  return panel.match(new RegExp(`(?:^|\\n|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'u'))?.[1];
};
const channel = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('Inter draws the Latin and the keys only, through unicode-range', () => {
  const faces = [...panel.matchAll(/@font-face\s*\{([^}]*)\}/gu)].map((m) => m[1]);
  const latin = faces.filter((face) => /font-family:\s*'Raff Latin'/u.test(face));
  assert.ok(latin.length >= 2, 'regular and semibold');
  for (const face of latin) {
    assert.match(face, /url\('fonts\/Inter-[A-Za-z]+\.ttf'\)/u);
    const ranges = face
      .match(/unicode-range:\s*([^;]+);/u)[1]
      .split(',')
      .map((part) => part.trim().replace(/^U\+/u, '').split('-').map((hex) => parseInt(hex, 16)))
      .map(([from, to = from]) => [from, to]);
    const covers = (cp) => ranges.some(([from, to]) => cp >= from && cp <= to);
    for (const cp of [0x41, 0x7a, 0x30, 0x39, 0x2f, 0x2318, 0x2325, 0x2303, 0x21e7, 0x2191]) {
      assert.ok(covers(cp), `covers U+${cp.toString(16)}`);
    }
    // Arabic words keep Almarai's own space, and Arabic quotes their own «».
    for (const cp of [0x20, 0xa0, 0xab, 0xbb, 0x60c, 0x627, 0x660]) {
      assert.ok(!covers(cp), `leaves U+${cp.toString(16)} to Almarai`);
    }
  }
  assert.match(rule('body') ?? '', /font-family:\s*'Raff Latin',\s*var\(--font-ui\);/u);
});

test('the search-match yellow is a token in both appearances, and ink reads on it', () => {
  for (const scope of [LIGHT, DARK]) {
    const yellow = token(scope, '--highlight');
    assert.match(yellow ?? '', /^#[0-9a-f]{6}$/u, `${scope} --highlight`);
    const ink = token(scope, '--ink');
    assert.ok(contrast(yellow, ink) >= 4.5, `${scope}: ${contrast(yellow, ink).toFixed(2)}:1`);
  }
  const mark = rule('mark');
  assert.match(mark ?? '', /background:\s*var\(--highlight\);/u);
  assert.match(mark ?? '', /color:\s*var\(--ink\);/u, 'a quiet link path turns to ink inside a match');
});

test('⌘1–9 are always on the row, in --ink-3', () => {
  const slot = rule('.row-index');
  assert.ok(slot, '.row-index has a rule');
  assert.doesNotMatch(slot, /display:\s*none/u);
  assert.match(slot, /color:\s*var\(--ink-3\);/u);
});

test('the selected row has a full teal edge, not a leading bar', () => {
  assert.equal(rule('.row.selected::after'), undefined);
  assert.match(rule('.row.selected') ?? '', /border-color:\s*var\(--accent\);/u);
});

test('day panels are 1px lines with their title at the start', () => {
  assert.match(rule('.day-head') ?? '', /color:\s*var\(--ink-3\);/u);
  assert.match(rule('.day-head::after') ?? '', /height:\s*1px;/u);
});

test('the settings icon is a gear, not sliders that read as a filter', () => {
  const svg = read('src/assets/icons/settings.svg');
  assert.match(svg, /<circle/u);
  assert.doesNotMatch(svg, /M2 4\.5h6\.5/u);
});

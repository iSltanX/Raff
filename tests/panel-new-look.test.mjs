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

// From the independent UI and accessibility reviews (phase 7).
test('hover buttons take room from the line, so source and time are never cut mid-word', () => {
  assert.match(panel, /\.row:hover \.row-preview,\s*\.row:focus-within \.row-preview\s*\{[^}]*padding-inline-end:\s*28px;/u);
  assert.match(
    panel,
    /\.row\.has-reorder:hover \.row-preview,\s*\.row\.has-reorder:focus-within \.row-preview\s*\{[^}]*padding-inline-end:\s*88px;/u
  );
});

test('the line’s quiet text takes --ink-2 on the hover tone, where --ink-3 falls under AA in Light', () => {
  const over = (base, alpha) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(base.slice(at, at + 2), 16));
    return `#${[r, g, b].map((c) => Math.round(c * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
  };
  const hover = over(token(LIGHT, '--bg-glass'), 0.045);
  assert.ok(contrast(token(LIGHT, '--ink-3'), hover) < 4.5, 'the reason for the rule still holds');
  assert.ok(contrast(token(LIGHT, '--ink-2'), hover) >= 4.5);
  assert.match(panel, /\.row:hover \.row-meta,\s*\.row:hover \.row-time,\s*\.row:hover \.link-rest\s*\{[^}]*color:\s*var\(--ink-2\);/u);
});

test('a day panel’s name starts where the rows’ text does', () => {
  assert.match(rule('.day-head') ?? '', /padding:\s*var\(--space-12\) calc\(var\(--space-8\) \+ 1px\) var\(--space-4\);/u);
});

// Sultan's decisions 4–6 on phase 7 (2026-12-02, through the coordination
// session: «نعم، اعتمدها»).
const rgba = (value) => value.match(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/u).slice(1).map(Number);
const composite = (base, overlay) => {
  const [r, g, b, a] = rgba(overlay);
  const under = [1, 3, 5].map((at) => parseInt(base.slice(at, at + 2), 16));
  return `#${under.map((c, i) => Math.round(c * (1 - a) + [r, g, b][i] * a).toString(16).padStart(2, '0')).join('')}`;
};
const sunken = (scope) => composite(token(scope, '--bg-glass'), token(scope, '--bg-sunken'));

test('decision 4: the panel’s smallest Arabic text is 12, the legend, a pinned name and a card’s time', () => {
  for (const selector of ['.shortcut-hint', '.row-label', '.card-foot .row-time']) {
    assert.match(rule(selector) ?? '', /font-size:\s*var\(--text-small\);/u, selector);
  }
  assert.match(tokens, /--text-small:\s*12px;/u);
});

test('decision 5: the paused strip stands on a neutral ground, its sign amber, never an amber ground', () => {
  assert.doesNotMatch(panel, /--warning-soft/u, 'no amber ground anywhere in the panel');
  assert.match(panel, /\.capture-strip\[data-tone='warning'\] \.capture-strip-icon\s*\{[^}]*color:\s*var\(--warning\);/u);
  assert.doesNotMatch(panel, /\.capture-strip\[data-tone='warning'\]\s*\{[^}]*background:/u, 'it keeps the strip’s own neutral ground');
  for (const scope of [LIGHT, DARK]) {
    const ground = sunken(scope);
    assert.ok(contrast(token(scope, '--ink'), ground) >= 4.5, `${scope} text on the strip`);
    assert.ok(contrast(token(scope, '--warning'), ground) >= 3, `${scope} the amber sign on the strip`);
  }
});

test('decision 6: the search placeholder is --ink-2, at AA on the field in both appearances', () => {
  assert.match(rule('.search-input::placeholder') ?? '', /color:\s*var\(--ink-2\);/u);
  for (const scope of [LIGHT, DARK]) {
    const ratio = contrast(token(scope, '--ink-2'), sunken(scope));
    assert.ok(ratio >= 4.5, `${scope}: ${ratio.toFixed(2)}:1`);
  }
  assert.equal(token(LIGHT, '--ink-3'), '#666f70', '--ink-3 itself is unchanged');
});

// The content tools (3.4): vectors for each, and which item gets which.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { FORMATS, formatHex, formatHsl, formatOklch, formatRgb, parseColor } = await import('../../src/js/tools/color.js');
const { analyzeLink } = await import('../../src/js/tools/link.js');
const { compactJson, formatJson, parsePath } = await import('../../src/js/tools/code.js');
const { extractValues, joinValues, uniqueValues } = await import('../../src/js/tools/extract.js');
const { TOOL_ACTIONS } = await import('../../src/js/tools/index.js');
const { registry, resetRegistryForTests } = await import('../../src/js/actions/registry.js');
const { register } = await import('../../src/js/tools/index.js');

const near = (a, b) => a.rgb.every((c, i) => Math.abs(c - b.rgb[i]) <= 1 / 255) && Math.abs(a.alpha - b.alpha) <= 0.002;

test('colour: the known vectors', () => {
  for (const text of ['#0F766E', '#0f766e', 'rgb(15 118 110)', 'rgb(15, 118, 110)']) {
    const color = parseColor(text);
    assert.equal(formatHex(color), '#0F766E', text);
    assert.equal(formatRgb(color), 'rgb(15 118 110)', text);
    assert.equal(formatHsl(color), 'hsl(175.3 77.4% 26.1%)', text);
    assert.equal(formatOklch(color), 'oklch(0.5109 0.0861 186.39)', text);
  }
  assert.equal(formatHex(parseColor('hsl(175.3 77.4% 26.1%)')), '#0F766E');
  assert.equal(formatHex(parseColor('oklch(0.5109 0.0861 186.39)')), '#0F766E');
});

test('colour: round trips stay within the declared precision, alpha kept', () => {
  const samples = ['#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#7f7f7f', '#0F766E80', '#abc', '#abcd', '#12345678'];
  for (const sample of samples) {
    const color = parseColor(sample);
    for (const [name, format] of FORMATS) {
      const back = parseColor(format(color));
      assert.ok(back && near(color, back), `${sample} through ${name}: ${format(color)}`);
      assert.equal(back.outOfGamut, false, `${sample} through ${name}`);
    }
  }
  assert.equal(formatRgb(parseColor('#0F766E80')), 'rgb(15 118 110 / 0.502)');
  assert.equal(formatHex(parseColor('rgba(15, 118, 110, 50%)')), '#0F766E80');
});

test('colour: outside sRGB warns, offers a fallback and keeps the original', () => {
  const color = parseColor('oklch(0.7 0.4 150)');
  assert.equal(color.outOfGamut, true);
  assert.ok(color.rgb.every((c) => c >= 0 && c <= 1));
  assert.equal(color.original, 'oklch(0.7 0.4 150)');
  assert.equal(formatOklch(color), 'oklch(0.7 0.4 150)');
});

test('colour: only a whole, valid value', () => {
  for (const text of ['#80421', 'color #fff', '#ggg', 'rgb(1 2)', 'rgb(1,2,3) x', 'order #123456 done', '']) {
    assert.equal(parseColor(text), null, text);
  }
});

test('link: tracking goes, path, function and anchor stay', () => {
  const info = analyzeLink('https://example.com/read?id=42&utm_source=x#notes');
  assert.equal(info.cleaned, 'https://example.com/read?id=42#notes');
  assert.equal(info.preferred, info.cleaned);
  assert.equal(info.domain, 'example.com');
  assert.equal(info.markdown, '[example.com](https://example.com/read?id=42#notes)');
  assert.deepEqual(info.removed, ['utm_source']);
  assert.equal(
    analyzeLink('https://example.com/a%20b?q=%D8%B1&fbclid=1&ref=home&gclid=2').cleaned,
    'https://example.com/a%20b?q=%D8%B1&ref=home'
  );
  assert.equal(analyzeLink('https://example.com/?utm_medium=x').cleaned, 'https://example.com/');
});

test('link: a signed or temporary link keeps its original', () => {
  const signed = 'https://files.example.com/a.pdf?X-Amz-Signature=abc&utm_source=x';
  const info = analyzeLink(signed);
  assert.equal(info.signed, true);
  assert.equal(info.preferred, signed);
  assert.equal(info.cleaned, 'https://files.example.com/a.pdf?X-Amz-Signature=abc');
  assert.equal(analyzeLink('see https://example.com'), null);
});

test('path: parts from the text alone', () => {
  assert.deepEqual(parsePath('/Projects/Raff/assets/logo.svg'), {
    path: '/Projects/Raff/assets/logo.svg',
    name: 'logo.svg',
    parent: '/Projects/Raff/assets',
    ext: 'svg',
  });
  const arabic = parsePath('/Users/a/مستندات المشروع/تقرير نهائي.pdf');
  assert.equal(arabic.name, 'تقرير نهائي.pdf');
  assert.equal(arabic.parent, '/Users/a/مستندات المشروع');
  assert.equal(arabic.ext, 'pdf');
  assert.equal(parsePath('~/.gitignore').ext, null);
  assert.equal(parsePath('src/js/panel.js').name, 'panel.js');
  for (const text of ['/help', 'and/or', '12/12/2026', 'https://example.com/a.js', '// note', 'a sentence / here']) {
    assert.equal(parsePath(text), null, text);
  }
});

test('JSON: laid out again with every value as written', () => {
  const source = '{ "a": "two  spaces, {not} [syntax]", "big": 12345678901234567890, "n": 1.0, "e": [], "o": {} }';
  const compact = '{"a":"two  spaces, {not} [syntax]","big":12345678901234567890,"n":1.0,"e":[],"o":{}}';
  assert.equal(compactJson(source), compact);
  assert.equal(
    formatJson(compact),
    '{\n  "a": "two  spaces, {not} [syntax]",\n  "big": 12345678901234567890,\n  "n": 1.0,\n  "e": [],\n  "o": {}\n}'
  );
  assert.equal(formatJson('{oops}'), null);
});

test('extract: values in order, in their context, digits as written', () => {
  const text = 'طلب 80421\nالمبلغ 165 ريالًا، الرمز 00412\nراسل a.b@example.com أو اتصل +966 50 123 4567\nالتاريخ 2026-12-18 و12 ديسمبر 2026، اللون #0F766E، الموقع https://example.com/x?y=1.';
  const values = extractValues(text);
  assert.deepEqual(
    values.map((v) => [v.kind, v.value]),
    [
      ['number', '80421'],
      ['number', '165'],
      ['number', '00412'],
      ['email', 'a.b@example.com'],
      ['phone', '+966 50 123 4567'],
      ['date', '2026-12-18'],
      ['date', '12 ديسمبر 2026'],
      ['color', '#0F766E'],
      ['link', 'https://example.com/x?y=1'],
    ]
  );
  assert.equal(values[0].before, 'طلب ');
  assert.equal(values[1].before, 'المبلغ ');
  assert.match(values[1].after, /^ ريالًا/u);
  assert.equal(joinValues(values.slice(0, 3)), '80421\n165\n00412');
  assert.deepEqual(extractValues('05، 0501234567 2026، ٠٠٤١٢').map((v) => v.kind), ['number', 'phone', 'number', 'number']);
});

test('extract: duplicates are removed only on request', () => {
  const values = extractValues('1 and 2 and 1');
  assert.equal(values.length, 3);
  assert.equal(joinValues(uniqueValues(values)), '1\n2');
});

test('the menu offers each kind of item its own tools', () => {
  resetRegistryForTests();
  register(registry);
  const offered = (type, text) =>
    registry.applicableActions(registry.actionContext({ items: [{ id: 'x', type, text }] })).map((a) => a.id);
  assert.deepEqual(offered('image', 'صورة 10×10'), ['tools:ocr']);
  assert.deepEqual(offered('code', '#0F766E'), ['tools:color']);
  assert.deepEqual(offered('link', 'https://example.com/read?id=42&utm_source=x'), ['tools:link']);
  assert.deepEqual(offered('code', '{"a":1}'), ['tools:json-format', 'tools:json-compact']);
  assert.deepEqual(offered('text', '/Users/a/report 2026.pdf'), ['tools:path']);
  assert.deepEqual(offered('text', 'طلب 80421'), ['tools:extract']);
  assert.deepEqual(offered('text', 'لا قيم هنا'), []);
  assert.deepEqual(offered('text', `${'x'.repeat(1000)}`), ['tools:extract']);
  assert.equal(TOOL_ACTIONS.length, registry.listActions().length);
  resetRegistryForTests();
});

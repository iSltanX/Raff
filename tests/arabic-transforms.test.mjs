// «لصق محوَّلًا» (المرحلة ١٠، قرارات سلطان 2026-12-02): سبعة تحويلات على
// ⌃⏎. Rust يحوّل النص الكامل عند اللصق (src-tauri/src/paste_arabic.rs)، واللوحة
// تعرف من logic.js أيّها يغيّر العنصر. والطرفان يقرآن المتجهات نفسها.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TRANSFORMS, transformText, transformChanges, hasTashkeel } from '../src/js/logic.js';

const { vectors } = JSON.parse(
  readFileSync(new URL('./fixtures/arabic-transforms-vectors.json', import.meta.url), 'utf8')
);
const show = (s) => JSON.stringify(s);

test('the seven, in Sultan’s order, with stable ids and labels', () => {
  assert.deepEqual(
    TRANSFORMS.map((t) => t.id),
    ['tashkeel', 'tatweel', 'latin-digits', 'hindi-digits', 'bidi-marks', 'steady', 'layout']
  );
  assert.deepEqual(
    TRANSFORMS.map((t) => t.label),
    [
      'بلا تشكيل',
      'بلا تطويل',
      'بأرقام لاتينية',
      'بأرقام هندية',
      'بلا علامات الاتجاه الخفية',
      'بترتيب لا ينقلب',
      'بتصحيح التخطيط',
    ]
  );
  for (const t of TRANSFORMS) {
    assert.ok(vectors.some((v) => v.transform === t.id), `${t.id} has vectors`);
  }
  assert.ok(vectors.every((v) => TRANSFORMS.some((t) => t.id === v.transform)), 'no stray ids');
});

for (const v of vectors.filter((x) => x.transform !== 'layout')) {
  test(`${v.transform}: ${v.note}`, () => {
    assert.equal(transformText(v.transform, v.input), v.expected, show(v.input));
    assert.equal(
      transformChanges(v.transform, v.input),
      v.input !== v.expected,
      `offered only where it changes something: ${show(v.input)}`
    );
  });
}

test('layout: offered wherever there are letters of either script, not elsewhere', () => {
  for (const v of vectors.filter((x) => x.transform === 'layout')) {
    assert.equal(transformChanges('layout', v.input), v.input !== v.expected, show(v.input));
  }
  assert.equal(transformChanges('layout', '١٢٣ — 456'), false);
  // Only letters an Arabic keyboard layout types: پ has no key on Apple's.
  assert.equal(transformChanges('layout', 'پ'), false);
  // The full key tables live in the system; the panel never converts it.
  assert.equal(transformText('layout', 'hgsghl'), null);
});

test('hasTashkeel follows the tashkeel transform, word-final tatweel included', () => {
  assert.equal(hasTashkeel('الســلام'), true);
  assert.equal(hasTashkeel('١٤٤٧هـ'), false, '«هـ» keeps its tatweel, so nothing to drop');
  assert.equal(hasTashkeel('مُحَمَّد'), true);
});

test('an unknown id and a missing text change nothing', () => {
  assert.equal(transformChanges('nope', 'مُحَمَّد'), false);
  assert.equal(transformText('nope', 'x'), null);
  assert.equal(transformChanges('tashkeel', null), false);
  assert.equal(transformChanges('tashkeel', undefined), false);
});

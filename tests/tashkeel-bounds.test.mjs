// «لصق بلا تشكيل» (IMP-06) is offered only where `without_tashkeel` in
// paste.rs would change the text; `hasTashkeel` has to draw the same line.
// Review 2026-10-22: a decomposed hamza or madda is part of its letter, and
// the Quranic signs that are symbols are not marks.
//
// 3.5: the marks, letters and direction marks are the same code points in
// paste_arabic.rs and logic.js, and the new cleanup steps
// (src/js/transforms/text.js) touch none of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hasTashkeel } from '../src/js/logic.js';
import { arabizePunct, collapseSpaces, joinLines, punctSpaces, removePageNumbers } from '../src/js/transforms/text.js';

test('hasTashkeel: marks yes; decomposed hamza, madda and Quranic symbols no', () => {
  assert.equal(hasTashkeel('مُحَمَّد'), true);
  assert.equal(hasTashkeel('الســلام'), true, 'tatweel');
  assert.equal(hasTashkeel('رحمٰن'), true, 'superscript alef');
  assert.equal(hasTashkeel('أم إن آمن ءٟ'), false, 'NFD أ إ آ');
  assert.equal(hasTashkeel('۝١ ۞ ۩ ۥۦ'), false, 'symbols and small letters');
  for (const mark of ['ۖ', 'ۜ', '۟', 'ۤ', 'ۧ', 'ۨ', '۪', 'ۭ', 'ٖ', 'ٞ']) {
    assert.equal(hasTashkeel(`ا${mark}`), true, mark.codePointAt(0).toString(16));
  }
});

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const rust = read('src-tauri/src/paste_arabic.rs');
const logic = read('src/js/logic.js');
const cleanup = read('src/js/transforms/text.js');

/** Code points of a Rust `matches!(c, ...)` in `fn name`. */
function rustSet(name) {
  const start = rust.indexOf(`fn ${name}(c: char) -> bool`);
  assert.ok(start >= 0, name);
  const body = rust.slice(start, rust.indexOf('\n}', start));
  const set = new Set();
  for (const m of body.matchAll(/'\\u\{([0-9A-Fa-f]+)\}'(?:\.\.='\\u\{([0-9A-Fa-f]+)\}')?/gu)) {
    const lo = parseInt(m[1], 16);
    const hi = parseInt(m[2] ?? m[1], 16);
    for (let cp = lo; cp <= hi; cp += 1) set.add(cp);
  }
  return set;
}

/** Code points of `const name = within([[lo, hi], ...])` in logic.js. */
function jsSet(name) {
  const start = logic.indexOf(`const ${name} = within(`);
  assert.ok(start >= 0, name);
  const body = logic.slice(start, logic.indexOf(']);', start));
  const set = new Set();
  for (const m of body.matchAll(/\[0x([0-9a-f]+), 0x([0-9a-f]+)\]/giu)) {
    for (let cp = parseInt(m[1], 16); cp <= parseInt(m[2], 16); cp += 1) set.add(cp);
  }
  return set;
}

const sorted = (set) => [...set].sort((a, b) => a - b);

test('«بلا تشكيل» drops the same marks on both sides', () => {
  assert.deepEqual(sorted(jsSet('isTashkeel')), sorted(rustSet('is_tashkeel')));
});

test('an Arabic letter is the same letter on both sides', () => {
  assert.deepEqual(sorted(jsSet('isArabicLetter')), sorted(rustSet('is_arabic_letter')));
});

test('the hidden direction marks are the same on both sides', () => {
  assert.deepEqual(sorted(jsSet('isBidiMark')), sorted(rustSet('is_bidi_mark')));
});

test('the cleanup reads the same letters as Arabic', () => {
  const line = cleanup.split('\n').find((l) => l.startsWith('const ARABIC_LETTER = '));
  const re = new RegExp(line.slice(line.indexOf('/') + 1, line.lastIndexOf('/')), 'u');
  const letters = jsSet('isArabicLetter');
  for (let cp = 0x0600; cp <= 0x08ff; cp += 1) {
    assert.equal(re.test(String.fromCodePoint(cp)), letters.has(cp), `U+${cp.toString(16)}`);
  }
});

test('no cleanup step touches a mark, a letter or a hamza', () => {
  const marks = [...jsSet('isTashkeel'), 0x0653, 0x0654, 0x0655, 0x0640].map((cp) => String.fromCodePoint(cp));
  const word = `ب${marks.join('ب')}ب`;
  const hamza = 'سُئِلَ المسؤولُ عن شيءٍ فرأى إنشاءَه، وأُمّ آمنة';
  for (const step of [arabizePunct, collapseSpaces, joinLines, punctSpaces, removePageNumbers]) {
    assert.equal(step(word), word, step.name);
    assert.equal(step(hamza), hamza, step.name);
  }
});

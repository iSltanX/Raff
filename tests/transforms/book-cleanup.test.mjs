// «تنظيف نص من كتاب» (الميزة 08): متجهات tests/fixtures/book-cleanup-vectors.json
// على src/js/transforms/text.js. كل معالجة تعمل وحدها، والوصل وحذف أرقام
// الصفحات بقرار القارئ، ولا تمسّ أيّ معالجة حرفًا.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzeBook, cleanBook, collapseSpaces, suggestions } from '../../src/js/transforms/text.js';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/book-cleanup-vectors.json', import.meta.url), 'utf8'));
const text = (value) => (value === '@document' ? fixture.document : value);
const show = (s) => JSON.stringify(s);
const letters = (s) => [...s].filter((c) => /[\p{L}\p{M}\p{N}]/u.test(c)).join('');

for (const v of fixture.analysis) {
  test(`analysis: ${v.name}`, () => {
    const a = analyzeBook(text(v.input));
    assert.deepEqual(a.lines.map((l) => l.kind), v.kinds);
    assert.deepEqual(a.joins.filter((j) => j.suggested).map((j) => j.at), v.suggestedJoins);
    assert.deepEqual(a.joins.filter((j) => !j.suggested).map((j) => j.at), v.otherJoins);
    assert.deepEqual(a.pages.map(({ line, number, year }) => ({ line, number, year })), v.pages);
  });
}

for (const v of fixture.cases) {
  test(`cleanup: ${v.name}`, () => {
    const choice = { steps: v.steps };
    if (v.joins) choice.joins = new Set(v.joins);
    if (v.pages) choice.pages = new Set(v.pages);
    assert.equal(cleanBook(text(v.input), choice), text(v.expected), show(text(v.input)));
  });
}

test('the document: the reader accepts the paragraph alone, the rest keeps its breaks', () => {
  const doc = fixture.document;
  const out = cleanBook(doc, { steps: { join: true }, joins: new Set([0, 1]) });
  assert.match(out, /^إن اللغة العربية من أغنى اللغات بما تحمله من معانٍ\.\n\n/u);
  for (const kept of ['المكانُ\nوالقلبُ', '- الأول\n- الثاني', '\n\n2026\n\n']) assert.ok(out.includes(kept), kept);
});

test('no step changes a letter: hamza, spelling and tashkeel come out as they went in', () => {
  const all = { pages: true, join: true, arabize: true, punct: true, collapse: true };
  for (const v of fixture.cases) {
    const before = text(v.input);
    const kept = { ...all, pages: false };
    assert.equal(letters(cleanBook(before, { steps: kept })), letters(before), v.name);
  }
  assert.equal(collapseSpaces('سُئِلَ  المسؤولُ   عن شيءٍ'), 'سُئِلَ المسؤولُ عن شيءٍ');
});

test('every step runs on its own, and none runs unasked', () => {
  const doc = fixture.document;
  assert.equal(cleanBook(doc, { steps: {} }), doc);
  for (const step of ['pages', 'join', 'arabize', 'punct', 'collapse']) {
    const out = cleanBook(doc, { steps: { [step]: true } });
    assert.equal(typeof out, 'string', step);
  }
  assert.equal(cleanBook(doc, { steps: { arabize: true } }), doc, 'nothing to arabize in the document');
});

test('the suggestions are what a choice left empty means', () => {
  const doc = fixture.document;
  const s = suggestions(analyzeBook(doc));
  const all = { pages: true, join: true, collapse: true };
  assert.equal(cleanBook(doc, { steps: all }), cleanBook(doc, { steps: all, joins: s.joins, pages: s.pages }));
});

test('a join the reader adds where none is suggested is made', () => {
  const out = cleanBook('- الأول\n- الثاني', { steps: { join: true }, joins: new Set([0]) });
  assert.equal(out, '- الأول - الثاني');
});

test('a text past 1000 characters is cleaned whole', () => {
  const line = 'كلمة  '.repeat(200);
  const input = `${line}\n${line}`;
  assert.ok(input.length > 1000);
  const out = cleanBook(input, { steps: { join: true, collapse: true } });
  assert.equal(out, `${'كلمة '.repeat(400).trim()}`);
});

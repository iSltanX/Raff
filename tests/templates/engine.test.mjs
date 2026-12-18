// القوالب (4.2، الميزة 12): مثال الوثيقة، والحقل المكرر، والرفّ الفارغ،
// وعدم تسرّب قيم استعمال إلى الذي يليه، والتاريخ بالتقويمين والأرقام 123.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fieldNames,
  fill,
  initialValues,
  syncFields,
  templateLang,
  todayValue,
} from '../../src/js/templates/engine.js';

const NOW = new Date(2026, 11, 25, 15, 5);
const BODY = 'مرحبًا {الاسم}، استلمنا طلبك رقم {رقم الطلب}، وموعد التسليم {التاريخ}.';
const FIELDS = [
  { name: 'الاسم', kind: 'manual' },
  { name: 'رقم الطلب', kind: 'manual' },
  { name: 'التاريخ', kind: 'gregorianDate' },
];
const none = { clipboard: null, racks: [] };

function use(body, fields, typed, lang = templateLang(body)) {
  const values = initialValues(fields, { now: NOW, lang, sources: none });
  for (const [name, value] of Object.entries(typed)) values.set(name, value);
  return fill(body, values);
}

test('the document example, in Arabic', () => {
  assert.equal(
    use(BODY, FIELDS, { الاسم: 'سارة', 'رقم الطلب': '80421' }),
    'مرحبًا سارة، استلمنا طلبك رقم 80421، وموعد التسليم 25 ديسمبر.'
  );
});

test('the same example, in English', () => {
  const body = 'Hello {name}, we received order {order number}; delivery is {date}.';
  const fields = [
    { name: 'name', kind: 'manual' },
    { name: 'order number', kind: 'manual' },
    { name: 'date', kind: 'gregorianDate' },
  ];
  assert.equal(
    use(body, fields, { name: 'Sara', 'order number': '80421' }),
    'Hello Sara, we received order 80421; delivery is December 25.'
  );
});

test('a repeated field is one question, filled everywhere', () => {
  const body = '{الاسم}، أهلًا بك يا { الاسم }. رقمك {رقم}.';
  assert.deepEqual(fieldNames(body), ['الاسم', 'رقم']);
  assert.equal(
    fill(body, new Map([['الاسم', 'سارة'], ['رقم', '7']])),
    'سارة، أهلًا بك يا سارة. رقمك 7.'
  );
});

test('a value holding braces is not filled again, and what is not a field stays', () => {
  assert.equal(
    fill('{أ} {ب} { } {}', new Map([['أ', '{ب}'], ['ب', 'x']])),
    '{ب} x { } {}'
  );
});

test('an empty rack leaves the field to be typed', () => {
  const fields = [{ name: 'رقم', kind: 'rack', rack: 2 }];
  const sources = { clipboard: null, racks: [{ n: 1, text: 'other' }] };
  assert.equal(initialValues(fields, { now: NOW, lang: 'ar', sources }).get('رقم'), '');
  sources.racks.push({ n: 2, text: '80421' });
  assert.equal(initialValues(fields, { now: NOW, lang: 'ar', sources }).get('رقم'), '80421');
});

test('each use starts from nothing: no value of the last one', () => {
  const first = initialValues(FIELDS, { now: NOW, lang: 'ar', sources: none });
  first.set('الاسم', 'سارة');
  const second = initialValues(FIELDS, { now: NOW, lang: 'ar', sources: none });
  assert.equal(second.get('الاسم'), '');
  assert.equal(second.get('رقم الطلب'), '');
});

test('the clipboard is read into its field, or left to be typed', () => {
  const fields = [{ name: 'مرجع', kind: 'clipboard' }];
  assert.equal(initialValues(fields, { now: NOW, lang: 'ar', sources: { clipboard: 'A-1', racks: [] } }).get('مرجع'), 'A-1');
  assert.equal(initialValues(fields, { now: NOW, lang: 'ar', sources: none }).get('مرجع'), '');
});

test('Gregorian, Hijri and the time are written in 123 digits in both languages', () => {
  assert.equal(todayValue('gregorianDate', { now: NOW, lang: 'ar', withYear: true }), '25 ديسمبر 2026');
  assert.equal(todayValue('gregorianDate', { now: NOW, lang: 'en', withYear: true }), 'December 25, 2026');
  assert.match(todayValue('hijriDate', { now: NOW, lang: 'ar', withYear: true }), /^16 رجب 1448/u);
  assert.match(todayValue('hijriDate', { now: NOW, lang: 'en', withYear: true }), /^Rajab 16, 1448/u);
  assert.equal(todayValue('hijriDate', { now: NOW, lang: 'ar' }), '16 رجب');
  for (const lang of ['ar', 'en']) {
    for (const kind of ['gregorianDate', 'hijriDate', 'time']) {
      const value = todayValue(kind, { now: NOW, lang, withYear: true });
      assert.match(value, /[0-9]/u);
      assert.doesNotMatch(value, /[\u0660-\u0669\u06f0-\u06f9\u200e\u200f\u061c]/u, `${kind} ${lang}: ${value}`);
    }
  }
});

test('editing the body keeps what each field was, and adds the new ones as typed', () => {
  const fields = syncFields('{التاريخ} {جديد}', [
    { name: 'التاريخ', kind: 'hijriDate', withYear: true },
    { name: 'راحل', kind: 'time' },
  ]);
  assert.deepEqual(fields, [
    { name: 'التاريخ', kind: 'hijriDate', withYear: true },
    { name: 'جديد', kind: 'manual' },
  ]);
});

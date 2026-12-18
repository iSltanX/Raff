// التحويلات المخصّصة (الميزة 07): الخطوات بالترتيب على النص الكامل، وتعطيل
// خطوة يتخطّاها، والناتج يطابق تطبيق الخطوات يدويًا. والتحويلات الستة من
// logic.js كما هي (متجهاتها في arabic-transforms-vectors.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformText } from '../../src/js/logic.js';
import { LIMITS, PRESETS, STEPS, STEP_IDS, definitionError, normalizeDefinition, runSteps, runTrace, stepOf } from '../../src/js/transforms/engine.js';
import { collapseSpaces, joinLines, punctSpaces } from '../../src/js/transforms/text.js';

const preset = (id) => PRESETS.find((p) => p.id === id).steps.map((step) => ({ step }));

test('«للنشر»: «كِتَــابٌ  جَدِيدٌ» becomes «كتاب جديد»', () => {
  assert.equal(runSteps('كِتَــابٌ  جَدِيدٌ', preset('publish')), 'كتاب جديد');
});

test('the steps are the six that need no keyboard tables, and the cleanup ones', () => {
  for (const id of ['tashkeel', 'tatweel', 'latin-digits', 'hindi-digits', 'bidi-marks', 'steady']) {
    assert.ok(STEP_IDS.includes(id), id);
    assert.equal(stepOf(id).run('مُحَمَّد ١٢٣'), transformText(id, 'مُحَمَّد ١٢٣'), id);
  }
  assert.ok(!STEP_IDS.includes('layout'), 'the layout fix needs the system’s key tables');
  for (const id of ['join-lines', 'collapse-spaces', 'punct-spaces', 'arabize-punct', 'page-numbers']) assert.ok(STEP_IDS.includes(id), id);
  assert.equal(new Set(STEPS.map((s) => s.label)).size, STEPS.length);
});

test('the six builtins as steps hold to the seven’s vectors', () => {
  const { vectors } = JSON.parse(readFileSync(new URL('../fixtures/arabic-transforms-vectors.json', import.meta.url), 'utf8'));
  for (const v of vectors.filter((x) => x.transform !== 'layout')) {
    assert.equal(runSteps(v.input, [{ step: v.transform }]), v.expected, `${v.transform}: ${v.note}`);
  }
});

test('the result is the steps applied by hand, in the saved order', () => {
  const input = '  المُعلّم  قال ،\nالدرسُ ١٢٣  مهم  ';
  assert.equal(
    runSteps(input, [{ step: 'tashkeel' }, { step: 'latin-digits' }, { step: 'punct-spaces' }, { step: 'collapse-spaces' }]),
    collapseSpaces(punctSpaces(transformText('latin-digits', transformText('tashkeel', input))))
  );
  assert.equal(runSteps('سطر\nسطر', preset('books')), collapseSpaces(joinLines('سطر\nسطر')));
  // The order matters: Hindi then Latin is not Latin then Hindi.
  assert.notEqual(runSteps('123', [{ step: 'hindi-digits' }, { step: 'latin-digits' }]), runSteps('123', [{ step: 'latin-digits' }, { step: 'hindi-digits' }]));
});

test('a step turned off is passed by, and the trace shows each text in turn', () => {
  const steps = [{ step: 'tashkeel', enabled: false }, { step: 'collapse-spaces' }];
  assert.equal(runSteps('كِتَابٌ  جديد', steps), 'كِتَابٌ جديد');
  const trace = runTrace('كِتَابٌ  جديد', steps);
  assert.deepEqual(trace, ['كِتَابٌ  جديد', 'كِتَابٌ  جديد', 'كِتَابٌ جديد']);
  assert.equal(trace.at(-1), runSteps('كِتَابٌ  جديد', steps));
});

test('a text past 1000 characters is turned whole', () => {
  const input = `${'كِتَابٌ  '.repeat(300)}نهايةٌ`;
  assert.ok(input.length > 1000);
  const out = runSteps(input, preset('publish'));
  assert.equal(out, `${'كتاب '.repeat(300)}نهاية`);
});

test('an unknown step is passed by rather than lose the text', () => {
  assert.equal(runSteps('نص', [{ step: 'nope' }]), 'نص');
});

test('a definition is checked as Rust checks it', () => {
  const ok = { id: 'a', name: ' للنشر ', shortcut: 1, steps: [{ step: 'tashkeel' }] };
  assert.equal(definitionError(ok), null);
  assert.deepEqual(normalizeDefinition(ok), { id: 'a', name: 'للنشر', shortcut: 1, steps: [{ step: 'tashkeel', enabled: true }] });
  assert.equal(definitionError({ ...ok, name: '  ' }), 'transforms.error.nameEmpty');
  assert.equal(definitionError({ ...ok, name: 'س'.repeat(LIMITS.name + 1) }), 'transforms.error.nameLong');
  assert.equal(definitionError({ ...ok, steps: [] }), 'transforms.error.noSteps');
  assert.equal(definitionError({ ...ok, steps: [{ step: 'layout' }] }), 'transforms.error.unknownStep');
  assert.equal(definitionError({ ...ok, shortcut: 10 }), 'transforms.error.shortcut');
  assert.equal(definitionError(ok, [{ id: 'b', name: 'للنشر', steps: [] }]), 'transforms.error.nameTaken');
  assert.equal(definitionError(ok, [{ id: 'b', name: 'آخر', shortcut: 1, steps: [] }]), 'transforms.error.shortcutTaken');
  assert.equal(definitionError({ ...ok, shortcut: null }, [{ id: 'b', name: 'آخر', shortcut: null }]), null);
});

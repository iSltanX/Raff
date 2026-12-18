// «سياسة كل تطبيق» (feature 20, 4.1): the list Settings edits, kept as Rust
// keeps it — one policy per app, «حتى إنهاء الجلسة» memory's alone, days
// within bounds — and «استبعد هذا التطبيق» acting only on a known source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_DAYS,
  changePolicy,
  clampDays,
  exclusionTarget,
  newPolicy,
  normalizePolicy,
  removePolicy,
  retentionsFor,
  upsertPolicy,
} from '../../src/js/privacy/policy.js';

test('a new policy is the general behaviour until changed', () => {
  assert.deepEqual(newPolicy(' com.example.mail ', 'Mail'), {
    bundleId: 'com.example.mail',
    name: 'Mail',
    capture: true,
    storage: 'disk',
    retention: { kind: 'general' },
  });
});

test('the three choices are independent, and stay consistent', () => {
  let policy = newPolicy('com.example.messages', 'Messages');
  policy = changePolicy(policy, { storage: 'memory' });
  assert.equal(policy.storage, 'memory');
  assert.equal(policy.capture, true, 'capture untouched');
  assert.deepEqual(policy.retention, { kind: 'session' }, 'memory lasts until Raff quits unless told otherwise');
  policy = changePolicy(policy, { retentionKind: 'lock' });
  assert.deepEqual(policy.retention, { kind: 'lock' });
  policy = changePolicy(policy, { retentionKind: 'session' });
  assert.deepEqual(policy.retention, { kind: 'session' });
  // Back to disk: «until Raff quits» cannot follow it there.
  policy = changePolicy(policy, { storage: 'disk' });
  assert.equal(policy.storage, 'disk');
  assert.deepEqual(policy.retention, { kind: 'general' });
  // Session forces memory, from any storage.
  assert.equal(normalizePolicy({ ...policy, retention: { kind: 'session' } }).storage, 'memory');
  policy = changePolicy(policy, { retentionKind: 'days', days: 30 });
  assert.deepEqual(policy.retention, { kind: 'days', days: 30 });
  policy = changePolicy(policy, { days: '7' });
  assert.deepEqual(policy.retention, { kind: 'days', days: 7 });
  policy = changePolicy(policy, { capture: false });
  assert.equal(policy.capture, false);
  assert.deepEqual(policy.retention, { kind: 'days', days: 7 }, 'the rest kept for when it is turned back on');
});

test('days are whole, at least one, at most ten years', () => {
  assert.equal(clampDays(0), 1);
  assert.equal(clampDays(-5), 1);
  assert.equal(clampDays(2.4), 2);
  assert.equal(clampDays(99999), MAX_DAYS);
  assert.equal(clampDays('abc'), 30);
});

test('memory offers no «general» limits, disk no «until quit»', () => {
  assert.deepEqual(retentionsFor('memory'), ['days', 'lock', 'session']);
  assert.deepEqual(retentionsFor('disk'), ['general', 'days', 'lock']);
});

test('one policy per app: upsert replaces in place, remove takes it out', () => {
  const a = newPolicy('a', 'A');
  const b = newPolicy('b', 'B');
  let list = upsertPolicy(upsertPolicy([], a), b);
  list = upsertPolicy(list, { ...a, capture: false });
  assert.deepEqual(
    list.map((p) => [p.bundleId, p.capture]),
    [
      ['a', false],
      ['b', true],
    ]
  );
  assert.deepEqual(removePolicy(list, 'a').map((p) => p.bundleId), ['b']);
  assert.deepEqual(removePolicy(undefined, 'a'), []);
});

test('«استبعد هذا التطبيق» needs the source: none, and it says so instead', () => {
  assert.equal(exclusionTarget({ sourceApp: 'Mail', sourceAppBundleId: '' }), null);
  assert.equal(exclusionTarget({ sourceApp: '', sourceAppBundleId: '  ' }), null);
  assert.equal(exclusionTarget(null), null);
  assert.deepEqual(exclusionTarget({ sourceApp: 'Mail', sourceAppBundleId: 'com.apple.mail' }), {
    bundleId: 'com.apple.mail',
    name: 'Mail',
  });
  assert.deepEqual(exclusionTarget({ sourceApp: '', sourceAppBundleId: 'com.x' }), { bundleId: 'com.x', name: 'com.x' });
});

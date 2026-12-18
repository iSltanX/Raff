// Feature 22 (4.1): «استبعد هذا التطبيق من الحفظ» on the item in hand, in
// the panel's action menu. The toast names the app and what the decision
// does, with Undo; Undo takes back that exclusion alone. Without a known
// source it says so and changes nothing. Nothing saved before is deleted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, minutesAgo, mountPanel, sampleItem } from '../helpers/panel-harness.mjs';

const initial = {
  pinned: [],
  history: [
    sampleItem('mail', { text: 'رسالة عمل', sourceApp: 'Mail', sourceAppBundleId: 'com.example.mail', createdAt: minutesAgo(1) }),
    sampleItem('nosource', { text: 'من مصدر مجهول', sourceApp: '', sourceAppBundleId: '', createdAt: minutesAgo(2) }),
  ],
  settings: { learningEnabled: false, excludedApps: [] },
  axTrusted: true,
};
const { dom, fake, uncaught } = await mountPanel(initial);
const doc = dom.window.document;
const { getAction, actionContext } = await import('../../src/js/actions/registry.js');
const item = (id) => initial.history.find((row) => row.id === id);
const toast = () => doc.getElementById('toast');
const toastText = () => toast()?.textContent ?? '';

let excluded = [];
fake.respond('exclude_app', ({ bundleId }) => {
  const added = !excluded.includes(bundleId);
  if (added) excluded.push(bundleId);
  return { added, saved: { onDisk: 3, inMemory: 1, pinned: 0 } };
});
fake.respond('undo_exclude_app', ({ bundleId }) => {
  const had = excluded.includes(bundleId);
  excluded = excluded.filter((id) => id !== bundleId);
  return had;
});

test('the action is in the registry, named for the item’s app', () => {
  const action = getAction('privacy:exclude-app');
  assert.ok(action, 'registered by the privacy area');
  assert.equal(action.group, 'privacy');
  const ctx = actionContext({ items: [item('mail')] });
  assert.equal(action.applies(ctx), true);
  assert.match(action.label(ctx), /Mail/u);
  assert.match(action.label(ctx), /استبعد/u);
  assert.equal(action.applies(actionContext({ items: [] })), false, 'nothing in hand, nothing to exclude');
});

test('excluding: the app’s name, the effect, what stays, and Undo', async () => {
  const action = getAction('privacy:exclude-app');
  const said = await action.run(actionContext({ items: [item('mail')] }));
  await flush(8);
  assert.equal(said, 'excluded');
  assert.deepEqual(fake.invocationArgs('exclude_app'), [{ bundleId: 'com.example.mail' }]);
  assert.match(toastText(), /Mail/u);
  assert.match(toastText(), /لن يُحفظ ما تنسخه منه/u, 'the effect');
  assert.match(toastText(), /4/u, 'what was kept before stays, counted');
  const undo = doc.getElementById('toast-action');
  assert.equal(undo.hidden, false);
  assert.match(undo.textContent, /تراجع/u);
  assert.equal(fake.invokeCount('forget_from_app'), 0, 'nothing saved before is deleted');

  undo.click();
  await flush(8);
  assert.deepEqual(fake.invocationArgs('undo_exclude_app'), [{ bundleId: 'com.example.mail' }]);
  assert.deepEqual(excluded, [], 'undo restores the state');
  assert.match(toastText(), /عاد حفظ ما تنسخه من/u);
});

test('an app already excluded: said, and nothing to undo', async () => {
  excluded = ['com.example.mail'];
  const said = await getAction('privacy:exclude-app').run(actionContext({ items: [item('mail')] }));
  await flush(8);
  assert.equal(said, 'already');
  assert.match(toastText(), /مستبعد من الحفظ من قبل/u);
});

test('no known source: the panel says it cannot tell, and calls nothing', async () => {
  const before = fake.invokeCount('exclude_app');
  const said = await getAction('privacy:exclude-app').run(actionContext({ items: [item('nosource')] }));
  await flush(8);
  assert.equal(said, 'unknown');
  assert.equal(fake.invokeCount('exclude_app'), before);
  assert.match(toastText(), /تعذّر تحديد التطبيق/u);
});

test('4.1: a rack written to disk refuses a row kept in memory, in words', async () => {
  const { errorMessage } = await import('../../src/js/panel/feedback.js');
  assert.match(errorMessage('raff/memory-only-rack'), /رفّ مؤقت أو طابور مؤقت/u);
});

test('no uncaught errors', () => {
  assert.deepEqual(uncaught, []);
});

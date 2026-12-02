// The browser mock is what design review and README screenshots see. Where it
// answers a command the way Rust never would, the page under review is in a
// state the app never reaches: a reordered shelf snapping back, an update
// window saying «جارٍ التحقق» forever (audit 025, as corrected by the
// verification).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { innerWidth: 900 };
const { mockInvoke } = await import('../src/js/mock.js');

const state = () => mockInvoke('get_state');

test('search_items answers with the ids whose full text matches, folded like the panel', async () => {
  assert.deepEqual(await mockInvoke('search_items', { query: 'pasteboarditems' }), ['r4']);
  // «الإبداع» found by «ابداع»: alef forms fold as in `normalize_for_search`.
  assert.deepEqual(await mockInvoke('search_items', { query: '  ابداع ' }), ['r1']);
  // ...on both sides: the query is folded too.
  assert.deepEqual(await mockInvoke('search_items', { query: 'الإبداع' }), ['r1']);
  assert.deepEqual(await mockInvoke('search_items', { query: 'PasteboardItems' }), ['r4']);
  assert.deepEqual(await mockInvoke('search_items', { query: '   ' }), [], 'an empty query matches nothing');
});

test('reorder_pinned keeps the order it was given', async () => {
  await mockInvoke('toggle_pin', { id: 'r5', isPinned: true });
  await mockInvoke('reorder_pinned', { ids: ['r5', 'p1'] });
  assert.deepEqual((await state()).pinned.map((item) => item.id), ['r5', 'p1']);
  await mockInvoke('reorder_pinned', { ids: ['p1', 'r5'] });
  assert.deepEqual((await state()).pinned.map((item) => item.id), ['p1', 'r5']);
});

test('clear_learning resets every row the way Rust does', async () => {
  await mockInvoke('clear_learning');
  const { pinned, history } = await state();
  for (const item of [...pinned, ...history]) {
    assert.equal(item.copyCount, 0, item.id);
    assert.equal(item.pasteCount, 0, item.id);
    assert.equal(item.lastUsedAt, item.createdAt, item.id);
  }
});

test('the update window opened from the menu checks once, as in the app', async () => {
  // Every way into the window goes through `open_updates`, which leaves one
  // check to claim; the second claim (the event after the load) finds none.
  assert.equal(await mockInvoke('consume_update_intent'), true);
  assert.equal(await mockInvoke('consume_update_intent'), false);
  // «التحقق» in Settings or About found a version: the window is handed
  // that version, once, instead of asking again (022 ج2).
  await mockInvoke('check_for_update');
  await mockInvoke('open_updates');
  const found = await mockInvoke('consume_update_intent');
  assert.equal(found.status, 'available');
  assert.equal(await mockInvoke('consume_update_intent'), false);
});

test('the racks answer as Rust does: previews in memory, refusals by code', async () => {
  const racks = () => mockInvoke('get_racks');
  const first = await racks();
  assert.equal(first.enabled, true);
  assert.deepEqual(
    first.racks,
    [1, 2, 3].map((n) => ({ n, kind: 'normal', queued: 0, expiresAt: null, item: null, sealState: null })),
    'three, empty',
  );
  assert.equal(first.lockedAvailable, true, 'a Mac with a Secure Enclave (المرحلة ١٣ب)');
  await mockInvoke('put_on_rack', { n: 2, id: 'r2' });
  const { item } = (await racks()).racks[1];
  assert.deepEqual(Object.keys(item).sort(), ['hasImage', 'placedAt', 'sourceApp', 'text', 'type']);
  assert.equal(item.type, 'link');
  await assert.rejects(mockInvoke('put_on_rack', { n: 4, id: 'r2' }), /raff\/no-such-rack/u);
  await assert.rejects(mockInvoke('put_on_rack', { n: 1, id: 'gone' }), /raff\/not-found/u);
  await mockInvoke('clear_rack', { n: 2 });
  assert.equal((await racks()).racks[1].item, null);
  // A racks patch changes only what it names (`RackPatch`).
  await mockInvoke('update_settings', { settings: { racks: { count: 4 } } });
  const settings = (await mockInvoke('get_settings')).settings;
  assert.equal(settings.racks.count, 4);
  assert.equal(settings.racks.shortcuts.length, 9, 'the shortcuts stay');
  assert.equal(settings.racks.restoreClipboard, true);
  await mockInvoke('update_settings', { settings: { racks: { count: 3 } } });
});

// المرحلة ١٢ تحاكي محرّك المرحلة ١١ إلى أن يُضمّ، بالعقد المقترح في
// phase12-engine-contract.md: `paste_from_rack` يلصق ما على الرفّ، ويرفض
// الفارغ بالرمز.
test('the racks’ engine is played as agreed: a rack pastes, an empty one refuses', async () => {
  await mockInvoke('put_on_rack', { n: 1, id: 'r1' });
  await mockInvoke('put_on_rack', { n: 3, id: 'r3' });
  assert.equal(await mockInvoke('paste_from_rack', { n: 1, plain: false }), true);
  await assert.rejects(mockInvoke('paste_from_rack', { n: 2, plain: false }), /raff\/rack-empty/u);
  await assert.rejects(mockInvoke('paste_from_rack', { n: 9, plain: true }), /raff\/no-such-rack/u);
  // As Rust's `RackStore::keep` (ت١١٦): a smaller count empties what is past it.
  await mockInvoke('update_settings', { settings: { racks: { count: 2 } } });
  await mockInvoke('update_settings', { settings: { racks: { count: 3 } } });
  const { racks } = await mockInvoke('get_racks');
  assert.equal(racks[0].item.text, 'الاجتماع يوم الأحد الساعة ١٠ صباحًا في قاعة الإبداع');
  assert.equal(racks[2].item, null, 'rack 3 went with the count');
  // Turned off, they are all emptied.
  await mockInvoke('update_settings', { settings: { racks: { enabled: false } } });
  await assert.rejects(mockInvoke('paste_from_rack', { n: 1, plain: false }), /raff\/racks-off/u);
  await mockInvoke('update_settings', { settings: { racks: { enabled: true } } });
  assert.equal((await mockInvoke('get_racks')).racks[0].item, null);
});

// المرحلة ١٣: `RackView` and `RackStore` — a queue appends and refuses when
// full, pastes its first and lets it go; a temporary rack carries its time;
// a change of kind moves what is on the rack as `configure` does.
test('the racks’ kinds are played as Rust plays them', async () => {
  const racks = async () => (await mockInvoke('get_racks')).racks;
  const kinds = (list) => mockInvoke('update_settings', { settings: { racks: { kinds: list } } });
  const settings = (await mockInvoke('get_settings')).settings.racks;
  assert.deepEqual(settings.kinds, Array(9).fill('normal'));
  assert.equal(settings.temporaryMinutes, 10);
  assert.equal(settings.clearOnRestart, false);
  assert.equal(settings.chord, true);
  await kinds(['queue', 'temporary']);
  await mockInvoke('put_on_rack', { n: 1, id: 'r1' });
  await mockInvoke('put_on_rack', { n: 1, id: 'r2' });
  let [queue, temporary] = await racks();
  assert.equal(queue.kind, 'queue');
  assert.equal(queue.queued, 2);
  assert.equal(queue.item.type, 'text', 'the first is the head');
  assert.equal(temporary.expiresAt, null, 'empty: no time');
  await mockInvoke('put_on_rack', { n: 2, id: 'r2' });
  temporary = (await racks())[1];
  assert.equal(temporary.kind, 'temporary');
  assert.ok(temporary.expiresAt > Date.now() + 9 * 60_000);
  // A paste from the queue lets go of its first.
  assert.equal(await mockInvoke('paste_from_rack', { n: 1, plain: false }), true);
  assert.equal((await racks())[0].queued, 1);
  // Full: refused by code, nothing dropped.
  for (let i = 0; i < 25; i += 1) await mockInvoke('put_on_rack', { n: 1, id: 'r1' }).catch(() => {});
  assert.equal((await racks())[0].queued, 20);
  await assert.rejects(mockInvoke('put_on_rack', { n: 1, id: 'r1' }), /raff\/queue-full/u);
  // Queue to normal keeps the first; temporary to anything empties.
  await kinds(['normal', 'normal']);
  const after = await racks();
  assert.equal(after[0].queued, 1);
  assert.equal(after[1].item, null);
  await mockInvoke('clear_rack', { n: 1 });
  await kinds(Array(9).fill('normal'));
});

test('clear_history empties history and keeps the shelf', async () => {
  await mockInvoke('clear_history');
  const { pinned, history } = await state();
  assert.deepEqual(history, []);
  assert.deepEqual(pinned.map((item) => item.id), ['p1', 'r5']);
});

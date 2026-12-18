// The actions registry (2.1; feature 24's base): what registers, what applies
// to a context, in which order, and what the built-in actions offer for a
// text, a link and a picture — the same answers the menu draws from.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  actionContext,
  applicableActions,
  getAction,
  labelOf,
  listActions,
  registerAction,
  registry,
  resetRegistryForTests,
  runAction,
} = await import('../../src/js/actions/registry.js');
const { registerBuiltins } = await import('../../src/js/actions/builtin.js');
const { AREAS, registerAreas } = await import('../../src/js/actions/areas.js');

const item = (id, type, text, extra = {}) => ({ id, type, text, isPinned: false, ...extra });

function builtins() {
  resetRegistryForTests();
  const calls = [];
  const changing = { t1: ['tashkeel', 'steady'], l1: ['steady'], i1: [] };
  registerBuiltins(registry, {
    paste: (...args) => calls.push(['paste', ...args]),
    copy: (id) => calls.push(['copy', id]),
    togglePin: (id) => calls.push(['pin', id]),
    openLabel: (id) => calls.push(['name', id]),
    remove: (id) => calls.push(['delete', id]),
    changingTransforms: (id) => changing[id] ?? [],
  });
  return calls;
}

const ids = (ctx) => applicableActions(ctx).map((action) => action.id);

test('an action needs an id, a group, a label and run; an id is taken once', () => {
  resetRegistryForTests();
  assert.throws(() => registerAction({ group: 'item', label: 'x', run() {} }), /id is required/u);
  assert.throws(() => registerAction({ id: 'a', label: 'x', run() {} }), /group is required/u);
  assert.throws(() => registerAction({ id: 'a', group: 'item', run() {} }), /label/u);
  assert.throws(() => registerAction({ id: 'a', group: 'item', label: 'x' }), /run is required/u);
  const remove = registerAction({ id: 'a', group: 'item', label: 'actions.copy', run() {} });
  assert.throws(() => registerAction({ id: 'a', group: 'item', label: 'x', run() {} }), /already registered/u);
  assert.equal(getAction('a').id, 'a');
  remove();
  assert.equal(getAction('a'), null, 'the returned function takes it away');
});

test('the context carries the items as an array, their types and the selection', () => {
  const ctx = actionContext({ items: [item('t1', 'text', 'x'), null], selection: 'x' });
  assert.equal(ctx.items.length, 1);
  assert.deepEqual([...ctx.types], ['text']);
  assert.equal(ctx.item.id, 't1');
  assert.equal(ctx.selection, 'x');
  const two = actionContext({ items: [item('a', 'text', 'a'), item('b', 'link', 'b')] });
  assert.equal(two.item, null, 'one item, or none named `item`');
  assert.equal(actionContext({ selection: '' }).selection, null);
  assert.ok(Object.isFrozen(ctx) && Object.isFrozen(ctx.items));
});

test('what applies is shown by group, then as registered; one that throws does not apply', () => {
  resetRegistryForTests();
  registerAction({ id: 'late', group: 'transform', label: 'x', run() {} });
  registerAction({ id: 'second', group: 'item', label: 'x', run() {} });
  registerAction({ id: 'first', group: 'paste', label: 'x', run() {} });
  registerAction({ id: 'never', group: 'item', label: 'x', applies: () => false, run() {} });
  registerAction({ id: 'broken', group: 'item', label: 'x', applies: () => { throw new Error('no'); }, run() {} });
  registerAction({ id: 'area', group: 'tools', label: 'x', run() {} });
  assert.deepEqual(ids(actionContext()), ['first', 'area', 'second', 'late'], 'the type tools sit above the item’s own');
  assert.deepEqual(listActions({ group: 'item' }).map((a) => a.id), ['second', 'never', 'broken']);
});

test('a label is a key in the interface language, or worded for the context', async () => {
  builtins();
  assert.equal(labelOf(getAction('copy'), actionContext()), 'نسخ');
  const pinned = actionContext({ items: [item('t1', 'text', 'x', { isPinned: true })] });
  assert.equal(labelOf(getAction('pin'), pinned), 'إلغاء التثبيت');
  assert.equal(labelOf(getAction('pin'), actionContext({ items: [item('t1', 'text', 'x')] })), 'تثبيت');
  const { setLanguage } = await import('../../src/js/i18n.js');
  setLanguage('en');
  try {
    assert.equal(labelOf(getAction('copy'), actionContext()), 'Copy');
    assert.equal(labelOf(getAction('pin'), pinned), 'Unpin');
  } finally {
    setLanguage('ar');
  }
});

test('a text, a link and a picture each get what applies to them, and nothing else', () => {
  builtins();
  const text = actionContext({ items: [item('t1', 'text', 'مُحَمَّد')] });
  assert.deepEqual(ids(text), ['paste', 'paste-plain', 'copy', 'pin', 'delete', 'transform:tashkeel', 'transform:steady']);
  const link = actionContext({ items: [item('l1', 'link', 'https://example.com')] });
  assert.deepEqual(ids(link), ['paste', 'paste-plain', 'copy', 'pin', 'delete', 'transform:steady']);
  const image = actionContext({ items: [item('i1', 'image', 'صورة 10×10')] });
  assert.deepEqual(ids(image), ['paste', 'copy', 'pin', 'delete'], 'no plain text and no transform for a picture');
  const pinned = actionContext({ items: [item('t1', 'text', 'x', { isPinned: true })] });
  assert.ok(ids(pinned).includes('name'), 'a pinned item can be named');
  assert.deepEqual(ids(actionContext()), [], 'nothing applies to nothing');
});

test('running an action does what its key does, and only where it applies', async () => {
  const calls = builtins();
  const text = actionContext({ items: [item('t1', 'text', 'مُحَمَّد')] });
  assert.equal(await runAction(getAction('transform:tashkeel'), text), true);
  assert.equal(await runAction(getAction('paste-plain'), text), true);
  assert.equal(await runAction(getAction('delete'), text), true);
  const image = actionContext({ items: [item('i1', 'image', 'x')] });
  assert.equal(await runAction(getAction('paste-plain'), image), false, 'not on a picture');
  assert.deepEqual(calls, [
    ['paste', 't1', false, 'tashkeel'],
    ['paste', 't1', true],
    ['delete', 't1'],
  ]);
});

test('the five areas exist and each registers through the registry it is handed', () => {
  assert.deepEqual(Object.keys(AREAS).sort(), ['presentation', 'privacy', 'templates', 'tools', 'transforms']);
  for (const register of Object.values(AREAS)) assert.equal(typeof register, 'function');
  resetRegistryForTests();
  registerAreas();
  // Each area adds its own actions, under its own prefix (transforms: 3.5, tools: 3.4).
  const ids = listActions().map((action) => action.id);
  for (const id of ['transforms:run', 'transforms:book', 'transforms:compare']) {
    assert.ok(ids.includes(id), `the transforms area registers ${id}`);
  }
  assert.ok(listActions({ group: 'tools' }).some((action) => action.id.startsWith('tools:')), 'the tools area registers its own');
});

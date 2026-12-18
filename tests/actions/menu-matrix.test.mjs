// The matrix (5.2, feature 24): for each kind of content and each count — one,
// several, mixed — the commands the one menu offers, in their order, in both
// languages; then the mixed choice, «treat as text», «send to a queue», the
// keyboard and the focus. All in the real panel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountPanel, sampleItem, emptyState, minutesAgo, flush } from '../helpers/panel-harness.mjs';

const SHORTCUTS = Array.from({ length: 9 }, (_, i) => ({ copy: `ctrl+alt+shift+${i + 1}`, paste: `ctrl+alt+${i + 1}` }));
const RACKS = {
  enabled: true,
  racks: [
    { n: 1, kind: 'normal', queued: 0, expiresAt: null, item: null },
    { n: 2, kind: 'queue', queued: 0, expiresAt: null, item: null },
  ],
};

const state = emptyState();
state.settings = {
  hotkey: 'shift+super+v',
  captureEnabled: true,
  learningEnabled: true,
  retentionDays: 0,
  racks: { enabled: true, count: 2, shortcuts: SHORTCUTS, restoreClipboard: true, noRestoreApps: [] },
};
const made = (id, text, minutes, extra) => sampleItem(id, { text, createdAt: minutesAgo(minutes), ...extra });
state.history = [
  made('image', 'صورة 10×10', 1, { type: 'image' }),
  made('color', '#ff0000', 2),
  made('link', 'https://example.com/a?utm_source=x', 3, { type: 'link' }),
  made('long', `${'سطر طويل '.repeat(30)}80421`, 4),
  made('row', 'اسم\tرقم\t80421', 5),
  made('path', '/Users/a/b.txt', 6),
  made('json', '{"a":1}', 7),
  made('image2', 'صورة 20×20', 8, { type: 'image' }),
];

const { dom, fake } = await mountPanel(state);
fake.respond('get_racks', () => structuredClone(RACKS));
fake.respond('add_to_queue', () => ({ n: 2, items: [] }));
fake.respond('ocr_item', (args) => ({ text: `ocr ${args.id}`, arabic: true }));
const w = dom.window;
const d = w.document;
const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
fake.emit('panel://shown');
await settle();

const { hooks } = await import('../../src/js/panel/state.js');
const { picks, syncPickMarks, togglePick } = await import('../../src/js/panel/list.js');
const { setLanguage } = await import('../../src/js/i18n.js');

const menu = () => d.getElementById('transform-menu');
const items = () => [...menu().querySelectorAll('[role="menuitem"]')];
const offered = () => items().map((el) => el.dataset.action);
const labels = () => items().map((el) => el.getAttribute('aria-label'));
const note = () => d.getElementById('transform-note').textContent;
const key = (name, extra = {}) =>
  menu().dispatchEvent(new w.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra }));

function pick(...ids) {
  picks.ids.clear();
  syncPickMarks();
  for (const id of ids) togglePick(id);
}
function open(id, ...picked) {
  hooks.actionMenu.close();
  pick(...picked);
  assert.ok(hooks.openActionMenu(id, 'all'));
}
async function choose(action) {
  const el = items().find((entry) => entry.dataset.action === action);
  assert.ok(el, `${action} is offered`);
  el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await settle();
}

/** The type's own commands, between what every item has. */
const around = (before, type, transforms, after = []) => [
  ...before,
  'paste', 'paste-plain', ...type, 'racks:split', 'copy', 'pin', 'delete',
  ...transforms.map((id) => `transform:${id}`),
  'compose:add', 'compose:collect-start', 'transforms:book', 'transforms:compare',
  ...after, 'privacy:exclude-app',
];
const AS_TEXT = ['selection:as-text'];

const ONE = {
  image: ['paste', 'tools:ocr', 'copy', 'pin', 'delete', 'compose:collect-start', 'privacy:exclude-app'],
  color: around([], ['tools:color'], ['layout'], AS_TEXT),
  link: around([], ['tools:link'], [], AS_TEXT),
  long: around([], ['tools:extract'], ['hindi-digits', 'steady', 'layout']),
  row: around([], ['tools:extract'], ['hindi-digits', 'steady', 'layout']),
  path: around([], ['tools:path'], ['layout'], AS_TEXT),
  json: around([], ['tools:json-format', 'tools:json-compact'], ['layout'], AS_TEXT),
};
const SEVERAL = {
  texts: { ids: ['long', 'row'], actions: ['compose:together', 'compose:add', 'compose:collect-start', 'selection:send'] },
  mixed: { ids: ['image', 'row'], actions: ['selection:ocr-first', 'selection:texts-only', 'compose:collect-start'] },
  pictures: { ids: ['image', 'image2'], actions: ['selection:ocr-first', 'compose:collect-start'] },
};

const words = (lang) =>
  Object.assign(
    {},
    ...['actions', 'tools', 'racks', 'compose', 'transforms', 'privacy'].map((area) => {
      try {
        return JSON.parse(readFileSync(new URL(`../../src/locales/${lang}/${area}.json`, import.meta.url), 'utf8'));
      } catch {
        return {};
      }
    })
  );

const seen = { ar: {}, en: {} };
for (const lang of ['ar', 'en']) {
  setLanguage(lang);
  await settle();
  for (const id of Object.keys(ONE)) {
    open(id);
    seen[lang][id] = { actions: offered(), labels: labels() };
  }
  for (const [name, { ids }] of Object.entries(SEVERAL)) {
    open(ids[0], ...ids);
    seen[lang][name] = { actions: offered(), labels: labels(), note: note() };
  }
}
setLanguage('ar');
hooks.actionMenu.close();
pick();

test('one item of each kind: its commands in order, the same in both languages', () => {
  for (const [id, expected] of Object.entries(ONE)) {
    for (const lang of ['ar', 'en']) assert.deepEqual(seen[lang][id].actions, expected, `${id} (${lang})`);
  }
});

test('several items: texts, mixed and pictures', () => {
  for (const [name, { actions }] of Object.entries(SEVERAL)) {
    for (const lang of ['ar', 'en']) assert.deepEqual(seen[lang][name].actions, actions, `${name} (${lang})`);
  }
});

test('a mixed selection says what is in it and names the choice about the pictures', () => {
  assert.equal(seen.ar.mixed.note, 'الصور: 1 · النصوص: 1 · اختر ما يُفعل بالصور');
  assert.equal(seen.en.mixed.note, 'Pictures: 1 · Texts: 1 · Choose what to do with the pictures');
  for (const lang of ['ar', 'en']) {
    const table = words(lang);
    assert.ok(seen[lang].mixed.labels.includes(table['actions.ocrFirst']));
    assert.ok(seen[lang].mixed.labels.includes(table['actions.textsOnly'].replace('{count}', '1')));
    assert.ok(seen[lang].texts.labels.includes(table['actions.sendToQueue']));
    assert.ok(seen[lang].image.labels.includes(table['tools.ocr.action']));
  }
});

test('image, then colour, then link: the commands change at once', () => {
  const tool = (id) => {
    open(id);
    return offered().filter((action) => action.startsWith('tools:'));
  };
  assert.deepEqual([tool('image'), tool('color'), tool('link')], [['tools:ocr'], ['tools:color'], ['tools:link']]);
  hooks.actionMenu.close();
});

test('the picks changing under the open menu redraws it', () => {
  open('long', 'long', 'row');
  picks.ids.add('image');
  hooks.actionMenu.sync(() => true);
  assert.deepEqual(offered(), SEVERAL.mixed.actions);
  hooks.actionMenu.close();
  pick();
});

test('texts only is the user’s choice: the menu opens again without the pictures', async () => {
  open('row', 'image', 'row', 'long');
  await choose('selection:texts-only');
  assert.ok(hooks.actionMenu.isOpen());
  assert.ok(offered().includes('selection:send') && offered().includes('compose:together'));
  await choose('selection:send');
  const [sent] = fake.invocationArgs('add_to_queue').slice(-1);
  assert.deepEqual(sent.values, [state.history[4].text, state.history[3].text], 'as copied, oldest first');
  assert.deepEqual(sent.from, ['row', 'long'], 'the rows go along, for the memory rule');
  assert.equal(sent.n, 2);
  pick();
});

test('pictures first: each picture is read, joined with the texts, and can be queued', async () => {
  open('image', 'image', 'row');
  await choose('selection:ocr-first');
  const card = d.querySelector('.tool-card');
  assert.equal(card.querySelector('textarea').value, `${state.history[4].text}\nocr image`);
  const send = [...card.querySelectorAll('button')].find((b) => b.textContent === 'أرسل إلى طابور');
  send.click();
  await settle();
  const [sent] = fake.invocationArgs('add_to_queue').slice(-1);
  assert.deepEqual(sent.from, ['row', 'image']);
  assert.equal(d.querySelector('.tool-card'), null);
  pick();
});

test('treat as text: the type’s own tool leaves, the text’s stay', async () => {
  open('path');
  await choose('selection:as-text');
  assert.ok(hooks.actionMenu.isOpen());
  assert.ok(!offered().includes('tools:path') && !offered().includes('selection:as-text'));
  assert.ok(offered().includes('transforms:book'));
  assert.equal(note(), 'يُعامل كنص');
  hooks.actionMenu.close();
});

test('extracted values go to a queue, one a place', async () => {
  open('long');
  await choose('tools:extract');
  const send = [...d.querySelectorAll('.tool-card button')].find((b) => b.textContent === 'أرسل إلى طابور');
  send.click();
  await settle();
  const [sent] = fake.invocationArgs('add_to_queue').slice(-1);
  assert.deepEqual(sent.values, ['80421']);
  assert.deepEqual(sent.from, ['long']);
});

test('the whole menu by keyboard, and closing it gives the focus back', () => {
  hooks.actionMenu.close();
  pick();
  const search = d.getElementById('search');
  search.focus();
  open('color');
  assert.equal(d.activeElement, menu());
  const count = items().length;
  const active = () => menu().getAttribute('aria-activedescendant');
  const walked = new Set([active()]);
  for (let i = 1; i < count; i += 1) {
    key('ArrowDown');
    walked.add(active());
  }
  assert.equal(walked.size, count, 'every command is reached');
  key('Home');
  assert.equal(active(), items()[0].id);
  key('End');
  assert.equal(active(), items().at(-1).id);
  key('Escape');
  assert.equal(hooks.actionMenu.isOpen(), false);
  assert.equal(d.activeElement, search);
});

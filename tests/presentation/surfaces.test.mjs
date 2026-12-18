// «وضع العرض» (5.1، الميزة 19): اختبار شامل للأسطح. كل محتوى هنا — نصوص
// العناصر وأسماؤها ومصادرها، وما في الرفوف وأسماؤها — يحمل العلامة ZXQ، ثم
// يُفتّش كل سطح في نصّه المرئي والمخفي لقارئ الشاشة وفي سمات الوصول: لا
// علامة والوضع مفعّل، والنوع والعدد باقيان، والكشف المؤقت يعود حجبه.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { click, flush, mountPanel, sampleItem, selectRowByKeyboard } from '../helpers/panel-harness.mjs';
import { keys } from '../compose/helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => readFileSync(path.join(here, '../../src', file), 'utf8');

const MARK = 'ZXQ';
const now = Date.now();
const item = (id, minutes, over) =>
  sampleItem(id, { createdAt: now - minutes * 60_000, sourceApp: `${MARK}App`, ...over });

const HISTORY = [
  item('a', 1, { text: `${MARK} alpha رقم الحساب` }),
  item('b', 2, { type: 'link', text: `https://${MARK.toLowerCase()}-host.example/${MARK}-path` }),
  item('c', 3, { type: 'code', text: `const ${MARK} = "alpha"\nreturn ${MARK}` }),
  item('p', 4, { type: 'image', text: `${MARK} 800×600`, hasImage: true }),
  item('m', 5, { text: `راسلني على ${MARK}mail@example.com أو https://example.com/${MARK}` }),
];
const PINNED = [item('n', 6, { text: `${MARK} مثبّت`, isPinned: true, pinnedOrder: 0, label: `${MARK}label` })];

const SHORTCUTS = Array.from({ length: 9 }, (_, i) => ({ copy: `ctrl+alt+shift+${i + 1}`, paste: `ctrl+alt+${i + 1}` }));
const held = (text) => ({ type: 'text', text, sourceApp: `${MARK}App`, placedAt: 1, hasImage: false });
const RACKS = {
  enabled: true,
  racks: [
    { n: 1, kind: 'queue', queued: 2, expiresAt: null, item: held(`${MARK} أول`), canRestore: false, name: `${MARK}name`, symbol: MARK },
    { n: 2, kind: 'normal', queued: 1, expiresAt: null, item: held(`${MARK} ثان`), name: `${MARK}name2` },
    { n: 3, kind: 'locked', queued: 1, expiresAt: null, sealState: 'ok', item: held('••••') },
  ],
};
const QUEUE = {
  n: 1,
  kind: 'queue',
  name: `${MARK}name`,
  symbol: MARK,
  looping: false,
  position: null,
  items: [`${MARK} أول`, `${MARK} تال`].map((text, i) => ({ id: `q${i}`, type: 'text', text, hasImage: false })),
  room: 18,
  max: 20,
  canRestore: false,
  expiresAt: null,
};

const { dom, fake, uncaught } = await mountPanel({
  pinned: PINNED,
  history: HISTORY,
  settings: { hotkey: 'shift+super+v', captureEnabled: true, racks: { enabled: true, count: 3, shortcuts: SHORTCUTS } },
  axTrusted: true,
  captureAlive: true,
});
fake.respond('get_racks', () => structuredClone(RACKS));
fake.respond('get_queue', () => structuredClone(QUEUE));
fake.respond('get_queue_text', () => QUEUE.items.map((value) => value.text));
fake.emit('panel://shown');
await flush(12);

const win = dom.window;
const doc = win.document;
const { press } = keys(dom);
const settle = () => flush(12);
const { getAction, actionContext } = await import('../../src/js/actions/registry.js');
const state = await import('../../src/js/presentation/state.js');

const byId = (id) => doc.getElementById(id);
const row = (id) => doc.querySelector(`.row[data-id="${id}"], .card[data-id="${id}"]`);
const stored = (id) => [...PINNED, ...HISTORY].find((entry) => entry.id === id);
const run = async (action, id) => {
  await getAction(action).run(actionContext({ items: [stored(id)] }));
  await settle();
};
const turn = async (active) => {
  fake.emit('raff://presentation', { active });
  await settle();
};

/** Every place under `root` a person or a screen reader can meet `MARK`:
 *  text nodes (sr-only ones too), accessible names, tooltips, field values. */
function leaks(root = doc.body) {
  const found = [];
  const seen = (where, value) => {
    if (String(value ?? '').toUpperCase().includes(MARK)) found.push(`${where}: ${value}`);
  };
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (el.closest('script, style')) continue;
    const name = `${el.tagName.toLowerCase()}#${el.id}.${el.className}`;
    for (const node of el.childNodes) if (node.nodeType === 3) seen(name, node.textContent);
    for (const attr of ['aria-label', 'aria-description', 'aria-valuetext', 'title', 'alt', 'placeholder', 'value', 'href', 'src']) {
      if (el.hasAttribute(attr)) seen(`${name}[${attr}]`, el.getAttribute(attr));
    }
    if (el !== byId('search') && typeof el.value === 'string') seen(`${name}.value`, el.value);
  }
  return found;
}
const noLeaks = (surface, root) => assert.deepEqual(leaks(root), [], `content shows in ${surface}`);

test('the panel: list, racks and open preview go quiet the moment it turns', async () => {
  selectRowByKeyboard(dom, 'a');
  press({ key: 'y', code: 'KeyY', metaKey: true });
  await settle();
  // Not a vacuous check: with the mode off the content is all there.
  assert.ok(leaks().length > 5, 'the shelf shows its content with the mode off');
  assert.equal(byId('preview').hidden, false);
  const rows = doc.querySelectorAll('.row').length;

  await turn(true);
  assert.equal(doc.documentElement.hasAttribute('data-presenting'), true);
  assert.equal(byId('presentation-strip').hidden, false);
  noLeaks('the panel');
  assert.equal(doc.querySelectorAll('.row').length, rows, 'the count stays');
  assert.match(row('a').textContent, /نص محجوب/u);
  assert.match(row('b').textContent, /رابط محجوب/u);
  assert.match(row('c').textContent, /شيفرة محجوبة/u);
  assert.match(row('p').textContent, /صورة محجوبة/u);
  // The words that stand for content are not hidden by the stylesheet.
  for (const placeholder of doc.querySelectorAll('.is-masked')) {
    assert.equal(placeholder.closest('[data-sensitive]'), null, placeholder.textContent);
  }
  // Racks: number and kind, no name and no content.
  const chips = [...doc.querySelectorAll('#rack-rail .rack-chip')];
  assert.equal(chips.length, 3);
  assert.equal(chips[0].querySelector('.rack-name').textContent, '1');
  assert.match(chips[1].querySelector('.sr-only').textContent, /نص محجوب/u);
  // Preview: its kind, its counts, and the way to reveal.
  assert.match(byId('preview').textContent, /نص محجوب/u);
  assert.ok(byId('preview').querySelector('[data-action="reveal"]'));
});

test('search: rows found are as hidden as the rest', async () => {
  const search = byId('search');
  search.value = 'alpha';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  await flush(20);
  assert.ok(doc.querySelectorAll('.row').length >= 1);
  noLeaks('the search results');
  search.value = '';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  await flush(20);
});

test('the grid of pictures: kind alone', async () => {
  click(dom, doc.querySelector('[data-filter="image"]'));
  await settle();
  noLeaks('the grid');
  assert.match(byId('list').textContent, /صورة محجوبة/u);
  assert.equal(byId('list').querySelector('img'), null);
  click(dom, doc.querySelector('[data-filter="all"]'));
  await settle();
});

test('reveal: one item alone, hidden again on leaving it or closing the panel', async (t) => {
  const revealedA = () => row('a').textContent.includes(`${MARK} alpha`);
  const reveal = async (id) => {
    selectRowByKeyboard(dom, id);
    await settle();
    press({ key: 'r', code: 'KeyR', altKey: true });
    await settle();
  };

  await t.test('⌥R shows it, and nothing else', async () => {
    selectRowByKeyboard(dom, 'a');
    if (byId('preview').hidden) press({ key: 'y', code: 'KeyY', metaKey: true });
    await settle();
    await reveal('a');
    assert.equal(revealedA(), true);
    assert.equal(row('a').querySelector('.preview-title').hasAttribute('data-sensitive'), false);
    assert.match(row('c').textContent, /شيفرة محجوبة/u);
    assert.equal(byId('preview').querySelector('.preview-text').textContent.includes('رقم الحساب'), true);
    press({ key: 'r', code: 'KeyR', altKey: true });
    await settle();
    assert.equal(revealedA(), false, 'and ⌥R hides it');
  });

  await t.test('leaving it hides it', async () => {
    await reveal('a');
    press({ key: 'ArrowDown' });
    await settle();
    assert.equal(revealedA(), false);
    assert.equal(state.revealedId(), null);
    noLeaks('the panel after the selection moved');
  });

  await t.test('closing the panel hides it, and opening it anew too', async () => {
    await reveal('a');
    fake.emit('panel://hidden');
    await settle();
    assert.equal(revealedA(), false);
    noLeaks('the panel after it closed');
    await reveal('a');
    fake.emit('panel://shown');
    await settle();
    assert.equal(state.revealedId(), null);
    noLeaks('the panel opened anew');
  });

  await t.test('the row’s button does what ⌥R does', async () => {
    click(dom, row('a').querySelector('.reveal-btn'));
    await settle();
    assert.equal(revealedA(), true);
    assert.equal(row('a').querySelector('.reveal-btn').getAttribute('aria-label'), 'احجب هذا العنصر');
    click(dom, row('a').querySelector('.reveal-btn'));
    await settle();
    assert.equal(revealedA(), false);
  });
});

test('composition: the bar and the review', async () => {
  click(dom, row('a'), { metaKey: true });
  click(dom, row('c'), { metaKey: true });
  await settle();
  noLeaks('the composition bar');
  press({ key: 'Enter' });
  await settle();
  const review = byId('compose-review');
  assert.equal(review.hidden, false, 'the review opens: it hides its own pieces');
  noLeaks('the review', review);
  assert.equal(review.querySelectorAll('.compose-review-entry').length, 2);
  assert.match(review.textContent, /نص محجوب/u);
  assert.equal(byId('compose-review-out').textContent, 'الناتج محجوب');
  assert.equal(byId('compose-review-out').hasAttribute('data-sensitive'), false);
  press({ key: 'Escape' });
  await settle();
  press({ key: 'Escape' });
  await settle();
});

test('the queue sheet, open before and after the switch', async () => {
  await turn(false);
  click(dom, doc.querySelector('.rack-queue-btn[data-n="1"]'));
  await settle();
  const sheet = byId('queue-sheet');
  assert.ok(leaks(sheet).length > 0, 'its values show with the mode off');
  await turn(true);
  noLeaks('the queue sheet', sheet);
  assert.equal(sheet.querySelectorAll('.queue-item').length, 2);
  assert.match(sheet.textContent, /نص محجوب/u);
  press({ key: 'Escape' }, sheet);
  await settle();
});

test('the split dialog', async () => {
  await run('racks:split', 'a');
  const sheet = byId('split-sheet');
  assert.ok(sheet);
  noLeaks('the split dialog', sheet);
  press({ key: 'Escape' }, sheet);
  await settle();
});

test('tool results are closed, and do not open while presenting', async () => {
  await turn(false);
  await run('tools:extract', 'm');
  const card = () => doc.querySelector('.tool-card');
  const shown = () => card() && !card().closest('[hidden]');
  assert.ok(shown() && leaks().some((found) => found.includes('mail@')), 'the card shows what it found');
  await turn(true);
  assert.ok(!shown(), 'closed by the switch');
  await run('tools:extract', 'm');
  assert.ok(!shown(), 'and not opened while presenting');
  assert.match(byId('toast').textContent, /وضع العرض/u);
  // The closed card's words left the page with it.
  noLeaks('the panel after a tool was asked for');
});

test('copying while presenting: the notice says nothing of the content', async () => {
  selectRowByKeyboard(dom, 'a');
  press({ key: 'c', code: 'KeyC', metaKey: true });
  await settle();
  assert.ok(fake.invokeCount('copy_item') > 0);
  noLeaks('the copy notice');
});

test('turned off, everything is back', async () => {
  await turn(false);
  assert.equal(doc.documentElement.hasAttribute('data-presenting'), false);
  assert.equal(byId('presentation-strip').hidden, true);
  assert.equal(doc.querySelector('.reveal-btn'), null);
  assert.match(row('a').textContent, /ZXQ alpha/u);
});

test('the switcher: numbers and kinds, no content and no names', async () => {
  const { render } = await import('../../src/js/switcher.js');
  const page = new JSDOM(source('switcher.html'));
  const root = page.window.document.getElementById('switcher');
  const draw = () => render(root, { open: true, mode: 'held', chosen: 1, racks: structuredClone(RACKS.racks) });
  draw();
  assert.ok(leaks(root).length > 0);
  // What was drawn before the switch is marked for the stylesheet.
  assert.ok(root.querySelector('.sw-text[data-sensitive]'));
  state.setPresenting(true);
  draw();
  noLeaks('the switcher', root);
  const cards = [...root.querySelectorAll('.sw-card')];
  assert.deepEqual(cards.map((card) => card.querySelector('.sw-name').textContent), ['الرفّ 1', 'الرفّ 2', 'الرفّ 3']);
  assert.equal(cards[0].querySelector('.sw-text').textContent, 'نص محجوب');
  assert.equal(cards[2].querySelector('.sw-text').textContent, '••••');
  assert.equal(root.querySelector('[data-sensitive]'), null, 'nothing left to hide, nothing hidden');
  state.setPresenting(false);
});

test('the HUD: a line drawn before the switch is hidden by it, a redacted one shows', async () => {
  const { render } = await import('../../src/js/hud.js');
  const page = new JSDOM(source('hud.html'));
  const root = page.window.document.getElementById('hud');
  render(root, { tone: 'ok', rack: 1, title: 'على الرفّ 1', detail: `${MARK} نص` });
  assert.ok(root.querySelector('#hud-detail').hasAttribute('data-sensitive'));
  state.setPresenting(true);
  render(root, { tone: 'ok', rack: 1, title: 'على الرفّ 1', detail: 'المحتوى محجوب' });
  assert.equal(root.querySelector('#hud-detail').hasAttribute('data-sensitive'), false);
  noLeaks('the HUD', root);
  state.setPresenting(false);
});

test('every window that draws content loads the stylesheet, which hides what is marked', () => {
  for (const file of ['index.html', 'switcher.html', 'hud.html']) {
    assert.match(source(file), /css\/presentation\.css/u, file);
  }
  assert.match(source('css/presentation.css'), /:root\[data-presenting\] \[data-sensitive\]\s*\{\s*visibility:\s*hidden/u);
  assert.deepEqual(uncaught, []);
});

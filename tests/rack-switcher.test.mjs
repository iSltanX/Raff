// «مبدّل الرفوف» and «الوتر» (المرحلة ١٣): the page draws what switcher.rs
// tells it and sends back the keys by name; and the source holds to what
// the brief asks — the digits through Carbon from the main queue, the
// switcher's content to its own window alone, nothing chosen at first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '..', file), 'utf8');
const html = read('src/switcher.html');
const production = (file) => read(`src-tauri/src/${file}`).split('\n#[cfg(test)]\nmod tests')[0];

const RACKS = [
  { n: 1, kind: 'normal', queued: 1, expiresAt: null, item: { type: 'text', text: 'رقم الحوالة', sourceApp: 'Notes', placedAt: 1, hasImage: false } },
  { n: 2, kind: 'queue', queued: 3, expiresAt: null, item: { type: 'link', text: 'https://example.com', sourceApp: 'Safari', placedAt: 1, hasImage: false } },
  { n: 3, kind: 'normal', queued: 0, expiresAt: null, item: null },
  { n: 4, kind: 'temporary', queued: 1, expiresAt: 9, item: { type: 'image', text: 'صورة 4×4', sourceApp: 'Preview', placedAt: 1, hasImage: true } },
];

async function page() {
  const dom = new JSDOM(html);
  const mod = await import('../src/js/switcher.js');
  return { root: dom.window.document.getElementById('switcher'), ...mod };
}

test('it opens with nothing chosen, a card for each rack in use', async () => {
  const { root, render } = await page();
  render(root, { open: true, mode: 'held', chosen: null, racks: RACKS });
  assert.equal(root.hidden, false);
  const cards = [...root.querySelectorAll('.sw-card')];
  assert.equal(cards.length, 4);
  assert.ok(cards.every((c) => c.getAttribute('aria-selected') === 'false'), 'nothing chosen');
  assert.equal(root.querySelector('#sw-cards').getAttribute('aria-activedescendant'), null);
  assert.equal(root.style.getPropertyValue('--cols'), '4');
  assert.equal(cards[0].querySelector('.sw-name').textContent, 'الرفّ ١');
  assert.equal(cards[0].querySelector('kbd').textContent, '1', 'the key stays Latin');
  assert.equal(cards[0].querySelector('.sw-text').textContent, 'رقم الحوالة');
  assert.equal(cards[0].querySelector('.sw-source').textContent, 'Notes');
});

test('the empty rack is dashed, disabled and says so; a picture says it is one', async () => {
  const { root, render } = await page();
  render(root, { open: true, mode: 'held', chosen: null, racks: RACKS });
  const empty = root.querySelector('#sw-3');
  assert.ok(empty.classList.contains('empty'));
  assert.equal(empty.getAttribute('aria-disabled'), 'true');
  assert.equal(empty.querySelector('.sw-text').textContent, 'فارغ');
  assert.equal(root.querySelector('#sw-4 .sw-text').textContent, 'صورة');
});

test('a queue says how many it holds, a temporary rack that it is one', async () => {
  const { root, render, kindLabel } = await page();
  render(root, { open: true, mode: 'held', chosen: null, racks: RACKS });
  assert.equal(root.querySelector('#sw-2 .sw-kind').textContent, 'طابور ٣');
  assert.equal(root.querySelector('#sw-4 .sw-kind').textContent, 'مؤقت');
  assert.equal(root.querySelector('#sw-1 .sw-kind'), null);
  assert.equal(kindLabel({ kind: 'queue', queued: 0 }), 'طابور');
});

test('the rack chosen is marked for the eye and for VoiceOver', async () => {
  const { root, render } = await page();
  render(root, { open: true, mode: 'held', chosen: 2, racks: RACKS });
  assert.equal(root.querySelector('#sw-2').getAttribute('aria-selected'), 'true');
  assert.equal(root.querySelector('#sw-1').getAttribute('aria-selected'), 'false');
  assert.equal(root.querySelector('#sw-cards').getAttribute('aria-activedescendant'), 'sw-2');
});

test('«V للتنقّل» is written on it, held and left open alike', async () => {
  const { root, render } = await page();
  render(root, { open: true, mode: 'held', chosen: null, racks: RACKS });
  const held = root.querySelector('#sw-hint');
  assert.match(held.textContent, /V للتنقّل/u);
  assert.match(held.textContent, /أفلت للّصق/u);
  assert.match(held.textContent, /⇧ لنصّ عادي/u);
  render(root, { open: true, mode: 'sticky', chosen: null, racks: RACKS });
  assert.equal(root.dataset.mode, 'sticky');
  assert.match(root.querySelector('#sw-hint').textContent, /الرقم أو V للاختيار/u);
  assert.match(root.querySelector('#sw-hint').textContent, /⏎ للّصق/u);
  assert.deepEqual(
    [...root.querySelectorAll('#sw-hint kbd')].map((k) => k.textContent),
    ['V', '⏎', 'Esc'],
  );
});

test('closed, what the racks hold leaves the page', async () => {
  const { root, render } = await page();
  render(root, { open: true, mode: 'held', chosen: 1, racks: RACKS });
  render(root, { open: false, mode: 'held', chosen: null, racks: [] });
  assert.equal(root.hidden, true);
  assert.equal(root.querySelectorAll('.sw-card').length, 0);
  assert.doesNotMatch(root.innerHTML, /رقم الحوالة/u);
});

test('content is drawn as text, never as markup', async () => {
  const { root, render } = await page();
  const racks = [{ ...RACKS[0], item: { ...RACKS[0].item, text: '<b>x</b>', sourceApp: '<i>y</i>' } }];
  render(root, { open: true, mode: 'held', chosen: null, racks });
  assert.equal(root.querySelector('.sw-text b'), null);
  assert.equal(root.querySelector('.sw-text').textContent, '<b>x</b>');
  assert.equal(root.querySelector('.sw-source i'), null);
});

test('the keys go to Rust by name; V held down is not V again', async () => {
  const { keyFor } = await page();
  assert.deepEqual(keyFor({ code: 'KeyV' }), { key: 'next', n: null, shift: false });
  assert.equal(keyFor({ code: 'KeyV', repeat: true }), null);
  assert.deepEqual(keyFor({ code: 'Digit3' }), { key: 'pick', n: 3, shift: false });
  assert.deepEqual(keyFor({ code: 'Numpad9' }), { key: 'pick', n: 9, shift: false });
  assert.equal(keyFor({ code: 'Digit0' }), null);
  assert.deepEqual(keyFor({ code: 'Enter', shiftKey: true }), { key: 'confirm', n: null, shift: true });
  assert.deepEqual(keyFor({ code: 'Escape' }), { key: 'cancel', n: null, shift: false });
  // Right to left: the next card is to the left.
  assert.equal(keyFor({ code: 'ArrowLeft' }).key, 'next');
  assert.equal(keyFor({ code: 'ArrowRight' }).key, 'previous');
  assert.equal(keyFor({ code: 'KeyA' }), null);
});

test('the page reaches Rust through the IPC layer alone', () => {
  const source = read('src/js/switcher.js');
  assert.match(source, /import \{ api, on \} from '\.\/store\.js'/u);
  assert.doesNotMatch(source, /__TAURI__\s*\.\s*core\b|\binvoke\s*\(/u);
  assert.doesNotMatch(source, /innerHTML/u, 'content as text only');
});

test('the switcher is built: its page is in the production files', () => {
  const build = read('scripts/build-frontend.mjs');
  for (const file of ['switcher.html', 'switcher.css', 'js/switcher.js']) {
    assert.ok(build.includes(`'${file}'`), file);
  }
  const capability = JSON.parse(read('src-tauri/capabilities/default.json'));
  assert.ok(capability.windows.includes('switcher'));
});

test('source: the chord\'s digits are Carbon\'s, registered from the main queue', () => {
  const chord = production('chord.rs');
  assert.doesNotMatch(chord, /global_shortcut\(\)/u, 'not through the plugin');
  const start = chord.slice(chord.indexOf('pub fn start('), chord.indexOf('fn begin_now('));
  assert.match(start, /dispatch_to_main/u, 'after the plugin\'s handler returns');
  // The guard is set before anything is shown, and no guard means no chord.
  const begin = chord.slice(chord.indexOf('fn begin_now('), chord.indexOf('fn on_layer_key('));
  // RA-021: the guard is `GUARD` itself — an hour in its place, or none,
  // fails here (`indexOf` gives -1 for a call that is gone).
  const guard = begin.indexOf('if !after(GUARD, move || on_guard(gen))');
  assert.ok(guard >= 0, 'the guard is set with GUARD');
  assert.ok(guard < begin.indexOf('chord_prompt('), begin);
  assert.match(chord, /pub const GUARD: Duration = Duration::from_millis\(1500\);/u);
  const hotkeys = production('hotkeys.rs');
  assert.match(hotkeys, /const NOT_HANDLED: i32 = -9874;/u, 'every other hot key passed on');
  assert.match(hotkeys, /signature != LAYER_SIGNATURE/u);
  // A digit takes the layer away before the engine is handed the work.
  const digit = chord.slice(chord.indexOf('Some(Action::ChordDigit(n)) =>'));
  assert.ok(digit.indexOf('chord.digit()') < digit.indexOf('rack_session::start'));
});

test('source: the switcher\'s content goes to its window alone, which takes no app\'s place', () => {
  const switcher = production('switcher.rs');
  assert.match(switcher, /app\.emit_to\(SWITCHER_LABEL, "raff:\/\/switcher"/u);
  assert.doesNotMatch(switcher, /app\.emit\("raff:\/\/switcher"/u);
  assert.match(switcher, /set_style_mask\(NON_ACTIVATING\)/u);
  // Closed: emptied, and click-through.
  const close = switcher.slice(switcher.indexOf('fn close('));
  assert.match(close, /set_ignore_mouse_events\(true\)/u);
  assert.match(close, /racks: Vec::new\(\)/u);
  // Only the panel and the switcher may take the key; the HUD never.
  const panel = production('panel.rs');
  assert.match(panel, /crate::switcher::takes_key\(this\)/u);
});

test('a locked rack: «مقفل» on its card, «••••» kept from VoiceOver (المرحلة ١٣ب)', async () => {
  const { root, render, kindLabel } = await page();
  assert.equal(kindLabel({ kind: 'locked', queued: 1 }), 'مقفل');
  const locked = { n: 1, kind: 'locked', queued: 1, expiresAt: null, sealState: 'ok', item: { type: 'text', text: '••••', sourceApp: '', placedAt: 1, hasImage: false } };
  render(root, { open: true, mode: 'held', chosen: null, racks: [locked] });
  const card = root.querySelector('.sw-card');
  assert.equal(card.querySelector('.sw-kind').textContent, 'مقفل');
  const text = card.querySelector('.sw-text');
  assert.equal(text.textContent, '••••');
  assert.equal(text.getAttribute('aria-hidden'), 'true');
  assert.equal(card.querySelector('.sw-source').textContent, '');
});

// RA-007: the chosen card's kind and source (`--ink-3`, 11px) read at AA in
// both appearances, as the panel's selected row does on `--bg-selected`.
test('the chosen card: its kind and source read at 4.5:1 or more, Light and Dark', () => {
  const tokens = read('src/tokens.css');
  const css = read('src/switcher.css');
  const scope = (name) => tokens.match(new RegExp(`${name.replace(/[[\]]/gu, '\\$&')}\\s*\\{([^}]*)\\}`, 'u'))?.[1] ?? '';
  const value = (body, name) => body.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6});`, 'u'))?.[1];
  const luminance = (hex) => {
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const chosen = css.match(/\.sw-card\[aria-selected='true'\]\s*\{([^}]*)\}/u)?.[1] ?? '';
  const ground = chosen.match(/background:\s*var\((--[\w-]+)\)/u)?.[1];
  assert.ok(ground, 'the chosen card has a ground of its own');
  for (const name of [':root', ":root[data-appearance='dark']"]) {
    const body = scope(name);
    const ratio = contrast(value(body, '--ink-3'), value(body, ground));
    assert.ok(ratio >= 4.5, `${name}: --ink-3 on ${ground} is ${ratio.toFixed(2)}:1`);
  }
});

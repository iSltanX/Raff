// The racks' HUD page draws what Rust tells it (hud.rs): its tone, its rack's
// tooth, its words — and nothing else.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(here, '..', 'src', 'hud.html'), 'utf8');

async function page() {
  const dom = new JSDOM(html);
  const { render } = await import('../src/js/hud.js');
  return { root: dom.window.document.getElementById('hud'), render };
}

test('a copy lights its rack\'s tooth and says the rack and the content', async () => {
  const { root, render } = await page();
  render(root, { tone: 'ok', action: 'copy', rack: 2, title: 'على الرفّ ٢', detail: 'مرحبًا' });
  assert.equal(root.dataset.tone, 'ok');
  assert.equal(root.dataset.tooth, '2');
  assert.equal(root.querySelector('#hud-title').textContent, 'على الرفّ ٢');
  assert.equal(root.querySelector('#hud-detail').textContent, 'مرحبًا');
});

test('a failure is drawn in its tone, its reason alone, and the next message replaces it', async () => {
  const { root, render } = await page();
  render(root, { tone: 'danger', action: 'paste', rack: 3, title: 'الرفّ ٣ فارغ.', detail: '' });
  assert.equal(root.dataset.tone, 'danger');
  assert.equal(root.querySelector('#hud-detail').textContent, '');
  render(root, { tone: 'warning', action: 'copy', rack: 1, title: 'الالتقاط موقوف…', detail: '' });
  assert.equal(root.dataset.tone, 'warning');
  assert.equal(root.dataset.tooth, '1');
  // An unknown tone is drawn as a failure, never as a success.
  render(root, { tone: 'nonsense', rack: 1, title: 'x' });
  assert.equal(root.dataset.tone, 'danger');
});

test('a rack past the third tooth has its number in the title, and no tooth lit alone', async () => {
  const { root, render } = await page();
  render(root, { tone: 'ok', rack: 7, title: 'على الرفّ ٧', detail: 'x' });
  assert.equal(root.dataset.tooth, 'all');
  render(root, { tone: 'danger', rack: 7, title: 'الرفّ ٧ فارغ.' });
  assert.equal(root.dataset.tooth, 'none');
});

test('the words are text, never markup', async () => {
  const { root, render } = await page();
  render(root, { tone: 'ok', rack: 1, title: '<img src=x onerror=alert(1)>', detail: '<b>x</b>' });
  assert.equal(root.querySelector('img'), null);
  assert.equal(root.querySelector('#hud-detail b'), null);
  assert.equal(root.querySelector('#hud-detail').textContent, '<b>x</b>');
});

test('the HUD is hidden from VoiceOver, which hears an announcement instead', () => {
  assert.match(html, /class="hud" id="hud"[^>]*aria-hidden="true"/u);
});

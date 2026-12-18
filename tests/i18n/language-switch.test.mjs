// Every window starts in the saved language before its first paint and
// follows `language-changed` live, without a reload (i18n-contract §1); the
// user's text keeps its own direction through the switch (§2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src');
const THEME = readFileSync(path.join(src, 'theme.js'), 'utf8');
const PAGES = readdirSync(src).filter((f) => f.endsWith('.html')).sort();

/** A page as the webview loads it, theme.js run, nothing else. */
function open(page, stored) {
  const dom = new JSDOM(readFileSync(path.join(src, page), 'utf8'), {
    url: `http://localhost/${page}`,
    runScripts: 'outside-only',
  });
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  if (stored) dom.window.localStorage.setItem('raff.language', stored);
  dom.window.eval(THEME);
  return dom;
}

const attrs = (dom) => {
  const root = dom.window.document.documentElement;
  return [root.getAttribute('lang'), root.getAttribute('dir')];
};

test('every page loads theme.js first and i18n.js as a module', () => {
  assert.ok(PAGES.length >= 8, PAGES.join());
  for (const page of PAGES) {
    const html = readFileSync(path.join(src, page), 'utf8');
    const head = html.slice(0, html.indexOf('</head>'));
    assert.match(head, /<script src="theme\.js"><\/script>/u, page);
    assert.ok(head.indexOf('theme.js') < head.indexOf('<link'), `${page}: theme.js before the stylesheets`);
    assert.match(html, /<script type="module" src="js\/i18n\.js"><\/script>/u, page);
  }
});

test('before the first paint: the saved language, Arabic when none', () => {
  for (const page of PAGES) {
    assert.deepEqual(attrs(open(page, 'en')), ['en', 'ltr'], page);
    assert.deepEqual(attrs(open(page, 'ar')), ['ar', 'rtl'], page);
    assert.deepEqual(attrs(open(page, null)), ['ar', 'rtl'], page);
    assert.deepEqual(attrs(open(page, 'fr')), ['ar', 'rtl'], `${page}: a third language is Arabic`);
  }
});

test('the mock switches every page live, and the user’s text stays dir="auto"', async () => {
  const doms = PAGES.map((page) => open(page, null));
  globalThis.window = doms[0].window;
  globalThis.document = doms[0].window.document;
  const { mockInvoke } = await import('../../src/js/mock.js');
  const i18n = await import('../../src/js/i18n.js');
  await new Promise((resolve) => setTimeout(resolve, 20)); // the listener is in

  const settings = async () => (await mockInvoke('get_settings')).settings;
  assert.equal((await settings()).language, 'ar', 'Arabic by default');
  await assert.rejects(mockInvoke('update_settings', { settings: { language: 'fr' } }));

  for (const [index, page] of PAGES.entries()) {
    const dom = doms[index];
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    const doc = dom.window.document;
    const copied = i18n.userContent(doc.createElement('p'));
    copied.textContent = 'Hello — مرحبًا ١٢٣';
    doc.body.append(copied);
    const heard = [];
    const stop = i18n.onLanguageChange((lang) => heard.push(lang));

    await mockInvoke('update_settings', { settings: { language: 'en' } });
    assert.deepEqual(attrs(dom), ['en', 'ltr'], `${page} in English`);
    assert.equal(dom.window.localStorage.getItem('raff.language'), 'en', `${page} remembers it`);
    assert.equal(copied.getAttribute('dir'), 'auto', `${page}: the copied text keeps its own direction`);
    assert.equal(copied.textContent, 'Hello — مرحبًا ١٢٣', 'and its digits');

    await mockInvoke('update_settings', { settings: { language: 'ar' } });
    assert.deepEqual(attrs(dom), ['ar', 'rtl'], `${page} back in Arabic`);
    assert.equal(copied.getAttribute('dir'), 'auto');
    stop();
    assert.deepEqual(heard, ['en', 'ar'], `${page}: one change each way`);
  }
  assert.equal((await settings()).language, 'ar');
});

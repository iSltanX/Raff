// src/js/i18n.js: plurals, 123 digits, the fallback to Arabic, and the
// marks that keep the user's text in its own direction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import {
  NAMESPACES,
  direction,
  formatDate,
  formatNumber,
  formatTime,
  getLanguage,
  ltrIsolate,
  onLanguageChange,
  plural,
  relativeTime,
  setLanguage,
  t,
  userContent,
} from '../../src/js/i18n.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const HINDI = /[٠-٩۰-۹]/u;

function inLanguage(lang, fn) {
  const before = getLanguage();
  setLanguage(lang);
  try {
    return fn();
  } finally {
    setLanguage(before);
  }
}

test('Arabic counts at 0, 1, 2, 3, 11 and 100 (i18n-contract §6)', () => {
  inLanguage('ar', () => {
    const items = [0, 1, 2, 3, 11, 100].map((n) => plural('core.count.items', n));
    assert.deepEqual(items, ['لا عناصر', 'عنصر واحد', 'عنصران', '3 عناصر', '11 عنصرًا', '100 عنصر']);
    const times = [1, 2, 3, 10, 11, 100].map((n) => plural('core.count.times', n));
    assert.deepEqual(times, ['مرة', 'مرتين', '3 مرات', '10 مرات', '11 مرة', '100 مرة']);
    assert.equal(plural('core.count.items', 103), '103 عناصر', 'the hundreds count as their last two digits');
    assert.equal(plural('core.count.items', 1500), '1,500 عنصر');
  });
});

test('English counts at 0, 1 and 2', () => {
  inLanguage('en', () => {
    assert.deepEqual([0, 1, 2].map((n) => plural('core.count.items', n)), ['0 items', '1 item', '2 items']);
    assert.deepEqual([0, 1, 2].map((n) => plural('core.count.times', n)), ['0 times', 'once', '2 times']);
  });
});

test('every number, date and time comes out in 123 digits, in both languages', () => {
  const at = new Date(Date.UTC(2026, 9, 20, 9, 5));
  for (const lang of ['ar', 'en']) {
    inLanguage(lang, () => {
      const made = [
        formatNumber(1234567.25),
        formatNumber(0.42, { style: 'percent' }),
        formatDate(at, { dateStyle: 'long', timeZone: 'UTC' }),
        formatTime(at, { timeStyle: 'short', timeZone: 'UTC' }),
        relativeTime(-3, 'day'),
        plural('core.count.items', 2048),
        t('core.time.minutesAgo', { n: 45 }),
      ];
      for (const text of made) assert.doesNotMatch(text, HINDI, `${lang}: ${text}`);
    });
  }
  inLanguage('ar', () => assert.equal(formatDate(at, { dateStyle: 'long', timeZone: 'UTC' }), '20 أكتوبر 2026'));
  inLanguage('en', () => assert.equal(formatDate(at, { dateStyle: 'long', timeZone: 'UTC' }), 'October 20, 2026'));
});

test('params are filled in; a missing one stays visible; an unknown key is itself', () => {
  inLanguage('ar', () => {
    assert.equal(t('core.racks.emptied.pair', { first: 4, last: 5 }), 'أُفرغ الرفّان 4 و5');
    assert.equal(t('core.racks.emptied.pair', { first: 4 }), 'أُفرغ الرفّان 4 و{last}');
    assert.equal(t('core.no.such.key'), 'core.no.such.key');
  });
});

test('direction follows the language; listeners hear each change once', () => {
  assert.equal(direction('ar'), 'rtl');
  assert.equal(direction('en'), 'ltr');
  assert.equal(direction('fr'), 'rtl', 'anything else is Arabic');
  const heard = [];
  const stop = onLanguageChange((lang) => heard.push(lang));
  setLanguage('en');
  setLanguage('en');
  setLanguage('ar');
  setLanguage('xx');
  stop();
  setLanguage('en');
  setLanguage('ar');
  assert.deepEqual(heard, ['en', 'ar']);
});

test('the user’s text takes its own direction; links and code stay left to right', () => {
  const { document } = new JSDOM('<!doctype html><p></p><span></span>').window;
  const para = userContent(document.querySelector('p'));
  const run = userContent(document.querySelector('span'), { inline: true });
  assert.equal(para.getAttribute('dir'), 'auto');
  assert.equal(para.style.unicodeBidi, 'plaintext');
  assert.equal(run.style.unicodeBidi, 'isolate');
  const code = ltrIsolate(document.createElement('code'));
  assert.equal(code.getAttribute('dir'), 'ltr');
  assert.equal(code.style.unicodeBidi, 'isolate');
});

test('a key with no English text falls back to the Arabic', async (t_) => {
  // A copy of i18n.js beside made-up catalogs: the real ones have no gap.
  const root = mkdtempSync(path.join(tmpdir(), 'raff-i18n-fallback-'));
  t_.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'js'));
  copyFileSync(path.join(here, '../../src/js/i18n.js'), path.join(root, 'js/i18n.js'));
  for (const lang of ['ar', 'en']) {
    mkdirSync(path.join(root, 'locales', lang), { recursive: true });
    for (const ns of NAMESPACES) writeFileSync(path.join(root, 'locales', lang, `${ns}.json`), '{}');
  }
  writeFileSync(
    path.join(root, 'locales/ar/core.json'),
    JSON.stringify({ 'core.only.arabic': 'عربي فقط', 'core.both': 'كلاهما' })
  );
  writeFileSync(path.join(root, 'locales/en/core.json'), JSON.stringify({ 'core.both': 'Both' }));
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const copy = await import(pathToFileURL(path.join(root, 'js/i18n.js')).href);
    copy.setLanguage('en');
    assert.equal(copy.t('core.both'), 'Both');
    assert.equal(copy.t('core.only.arabic'), 'عربي فقط');
    copy.t('core.only.arabic');
  } finally {
    console.warn = realWarn;
  }
  assert.equal(warnings.filter((w) => w.includes('core.only.arabic')).length, 1, 'warned once');
});

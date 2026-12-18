// The interface's two languages (i18n-contract.md): Arabic by default,
// English by choice. Every window reads its strings, numbers, dates and
// direction from here.
//
// The strings live in `src/locales/{ar,en}/<ns>.json`, one file per
// namespace, as flat dotted keys that start with the namespace
// (`"core.time.now"`). The list of namespaces is fixed: a later phase fills
// its own file, it never edits this list. `scripts/i18n-check.mjs` holds the
// two languages to the same keys, the same `{params}` and the plural forms.
//
// Every number the app makes is written in 123 digits, in both languages:
// each formatter's locale carries `-u-nu-latn`. Text the user copied is never
// passed through here; it keeps the digits it came with.

export const LANGUAGES = Object.freeze(['ar', 'en']);
export const DEFAULT_LANGUAGE = 'ar';
export const NAMESPACES = Object.freeze([
  'core',
  'panel',
  'settings',
  'windows',
  'compose',
  'racks',
  'tools',
  'transforms',
  'privacy',
  'templates',
  'usage',
  'presentation',
  'actions',
  'backup',
]);

/** Where each window finds the last language before its first paint
 *  (theme.js reads it, this module writes it). */
export const LANGUAGE_STORAGE_KEY = 'raff.language';

const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);

async function readCatalog(lang, ns) {
  const url = new URL(`../locales/${lang}/${ns}.json`, import.meta.url);
  try {
    if (isNode && url.protocol === 'file:') {
      const { readFile } = await import('node:fs/promises');
      return JSON.parse(await readFile(url, 'utf8'));
    }
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (err) {
    // A missing file must not take the window down: its keys fall back to
    // Arabic, then to the key itself.
    console.warn(`raff: could not load ${lang}/${ns}.json`, err);
    return {};
  }
}

const catalogs = Object.fromEntries(
  await Promise.all(
    LANGUAGES.map(async (lang) => {
      const parts = await Promise.all(NAMESPACES.map((ns) => readCatalog(lang, ns)));
      return [lang, Object.assign({}, ...parts)];
    })
  )
);

/** `'en'` or `'ar'`: anything else (a missing field, a third language) is
 *  Arabic, as the contract reads an old settings file. */
export function normalizeLanguage(value) {
  return value === 'en' ? 'en' : DEFAULT_LANGUAGE;
}

const rootElement = () => globalThis.document?.documentElement ?? null;

let current = normalizeLanguage(rootElement()?.getAttribute('lang'));
const listeners = new Set();

export function getLanguage() {
  return current;
}

/** The interface's direction: `'rtl'` for Arabic, `'ltr'` for English. */
export function direction(lang = current) {
  return normalizeLanguage(lang) === 'ar' ? 'rtl' : 'ltr';
}

/** The locale every formatter uses: the interface language, Gregorian
 *  calendar, 123 digits. */
export function locale(lang = current) {
  return `${normalizeLanguage(lang)}-u-ca-gregory-nu-latn`;
}

function applyToDocument(lang) {
  const root = rootElement();
  if (!root) return;
  root.setAttribute('lang', lang);
  root.setAttribute('dir', direction(lang));
}

function remember(lang) {
  try {
    (globalThis.window ?? globalThis).localStorage?.setItem(LANGUAGE_STORAGE_KEY, lang);
  } catch {
    // An opaque origin (a test page) has no storage; the next window then
    // starts in Arabic until the settings arrive.
  }
}

/**
 * Switches the interface language live: `<html lang dir>`, the remembered
 * choice, and every `onLanguageChange` listener. The same language again
 * only re-applies the document's attributes.
 */
export function setLanguage(value) {
  const lang = normalizeLanguage(value);
  applyToDocument(lang);
  remember(lang);
  if (lang === current) return;
  current = lang;
  for (const listener of [...listeners]) {
    try {
      listener(lang);
    } catch (err) {
      console.error('raff: a language listener failed', err);
    }
  }
}

/** Takes the language from settings as read from Rust, when they carry one. */
export function syncLanguage(settings) {
  if (settings && typeof settings.language === 'string') setLanguage(settings.language);
}

/** Calls `listener(lang)` after each change; returns the unsubscribe. */
export function onLanguageChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const warned = new Set();

function lookup(key) {
  const own = catalogs[current]?.[key];
  if (own !== undefined) return own;
  const arabic = catalogs.ar?.[key];
  if (current !== 'ar' && arabic !== undefined && !warned.has(key)) {
    warned.add(key);
    console.warn(`raff: "${key}" has no ${current} text; showing the Arabic`);
  }
  return arabic;
}

function interpolate(text, params) {
  return text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/gu, (whole, name) => {
    if (!params || !(name in params)) return whole;
    const value = params[name];
    return typeof value === 'number' ? formatNumber(value) : String(value);
  });
}

/** The pluralRules category for `n` in the interface language. */
export function pluralCategory(n, lang = current) {
  return new Intl.PluralRules(normalizeLanguage(lang)).select(n);
}

/**
 * The string for `key`, its `{params}` filled in (numbers in 123 digits).
 * A plural key given `params.n` picks its form; `plural()` says it plainly.
 * A key with no text at all comes back as itself, so it shows and is found.
 */
export function t(key, params) {
  const value = lookup(key);
  if (value === undefined) return key;
  if (typeof value === 'object' && value !== null) {
    const n = Number(params?.n);
    return interpolate(value[pluralCategory(Number.isFinite(n) ? n : 0)] ?? value.other ?? key, params);
  }
  return interpolate(String(value), params);
}

/** A count with its noun, in the form the language gives `n`
 *  (Arabic: zero one two few many other; English: one other). */
export function plural(key, n, params = {}) {
  return t(key, { ...params, n });
}

/** A number the app makes, in 123 digits and the language's separators. */
export function formatNumber(value, options) {
  return new Intl.NumberFormat(locale(), options).format(value);
}

/** A date in the interface language (`options` as Intl.DateTimeFormat's;
 *  a medium date by default). */
export function formatDate(value, options = { dateStyle: 'medium' }) {
  return new Intl.DateTimeFormat(locale(), options).format(value);
}

/** A time of day in the interface language. */
export function formatTime(value, options = { timeStyle: 'short' }) {
  return new Intl.DateTimeFormat(locale(), options).format(value);
}

/** «قبل ٣ أيام» / “3 days ago” as Intl words it: `value` negative for the
 *  past. The panel's compact times are logic.js `timeAgo`. */
export function relativeTime(value, unit, options = { numeric: 'auto' }) {
  return new Intl.RelativeTimeFormat(locale(), options).format(value, unit);
}

/**
 * Marks `el` as the user's own text: it takes its direction from what it
 * says, never from the interface (contract §2). `inline` for a run inside a
 * line (isolated); otherwise a paragraph (plaintext).
 */
export function userContent(el, { inline = false } = {}) {
  el.setAttribute('dir', 'auto');
  el.style.unicodeBidi = inline ? 'isolate' : 'plaintext';
  return el;
}

/** A link, code, path or phone number inside an interface line: always
 *  left to right, isolated from the words around it. */
export function ltrIsolate(el) {
  el.setAttribute('dir', 'ltr');
  el.style.unicodeBidi = 'isolate';
  return el;
}

let syncing = false;

/**
 * Follows `language-changed` (Rust sends it to every window once the setting
 * changes). Started by itself in any window; idempotent.
 */
export function startLanguageSync() {
  if (syncing || !globalThis.document) return;
  syncing = true;
  applyToDocument(current);
  import('./store.js')
    .then(({ on }) => on('language-changed', (event) => setLanguage(event?.payload?.language)))
    .catch((err) => console.warn('raff: language-changed is not followed', err));
}

startLanguageSync();

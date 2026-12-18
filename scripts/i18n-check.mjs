// Holds the two interface languages to each other (i18n-contract.md §5).
// Fails when:
//   - a namespace file, or a key, is in one language and not the other;
//   - a value is empty, or a string in one language and plurals in the other;
//   - a key does not start with its file's namespace;
//   - a `{param}` is in one language and not the other;
//   - plurals miss a form (Arabic: zero one two few many other; English:
//     one other) or name one the language does not have;
//   - `src/locales` lacks a namespace i18n.js lists;
//   - a file in src/js/** or src/*.html has more lines of Arabic text than
//     scripts/i18n-baseline.json allows. The baseline only goes down:
//     `--lower-baseline` writes the lower counts, never a higher one.
//
// Checks `src/locales` and, when it exists, `src-tauri/locales`.
// `--root=<dir>` checks another tree (the tests' made-up projects).

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PLURAL_FORMS = Object.freeze({
  ar: ['zero', 'one', 'two', 'few', 'many', 'other'],
  en: ['one', 'other'],
});
const LANGUAGES = Object.keys(PLURAL_FORMS);
const LOCALE_ROOTS = ['src/locales', 'src-tauri/locales'];
const BASELINE = 'scripts/i18n-baseline.json';

const ARABIC_LETTER = /[\u0620-\u064a\u0671-\u06d3\u06fa-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufefc]/u;
const PARAM = /\{([A-Za-z_][A-Za-z0-9_]*)\}/gu;

const isPlural = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function paramsOf(value) {
  const texts = isPlural(value) ? Object.values(value) : [value];
  const names = new Set();
  for (const text of texts) if (typeof text === 'string') for (const m of text.matchAll(PARAM)) names.add(m[1]);
  return names;
}

function readJson(file, errors) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!isPlural(parsed)) throw new Error('not an object of keys');
    return parsed;
  } catch (err) {
    errors.push(`${file}: ${err.message}`);
    return null;
  }
}

/** The namespaces i18n.js loads, or null when the tree has no i18n.js. */
function listedNamespaces(root) {
  const file = path.join(root, 'src/js/i18n.js');
  if (!existsSync(file)) return null;
  const list = readFileSync(file, 'utf8').match(/NAMESPACES\s*=\s*Object\.freeze\(\[([^\]]*)\]/u);
  return list ? [...list[1].matchAll(/'([a-z]+)'/gu)].map((m) => m[1]) : null;
}

function checkValue(where, lang, key, value, errors) {
  if (typeof value === 'string') {
    if (!value.trim()) errors.push(`${where}: "${key}" is empty in ${lang}`);
    return;
  }
  if (!isPlural(value)) {
    errors.push(`${where}: "${key}" in ${lang} is neither text nor plural forms`);
    return;
  }
  const forms = PLURAL_FORMS[lang];
  for (const form of forms) {
    if (!(form in value)) errors.push(`${where}: "${key}" in ${lang} lacks the plural form "${form}"`);
  }
  for (const [form, text] of Object.entries(value)) {
    if (!forms.includes(form)) errors.push(`${where}: "${key}" in ${lang} has "${form}", not a ${lang} plural form`);
    else if (typeof text !== 'string' || !text.trim()) errors.push(`${where}: "${key}" in ${lang}, form "${form}", is empty`);
  }
}

function checkLocales(root, localeRoot, errors) {
  const base = path.join(root, localeRoot);
  if (!existsSync(base)) return;
  const files = Object.fromEntries(
    LANGUAGES.map((lang) => {
      const dir = path.join(base, lang);
      const names = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
      return [lang, new Set(names.map((f) => f.slice(0, -'.json'.length)))];
    })
  );
  const namespaces = new Set(LANGUAGES.flatMap((lang) => [...files[lang]]));

  if (localeRoot === 'src/locales') {
    for (const ns of listedNamespaces(root) ?? []) {
      for (const lang of LANGUAGES) {
        if (!files[lang].has(ns)) errors.push(`${localeRoot}/${lang}/${ns}.json is missing (i18n.js loads it)`);
      }
    }
  }

  for (const ns of [...namespaces].sort()) {
    const catalogs = {};
    for (const lang of LANGUAGES) {
      if (!files[lang].has(ns)) {
        errors.push(`${localeRoot}/${lang}/${ns}.json is missing (the other language has it)`);
        continue;
      }
      catalogs[lang] = readJson(path.join(base, lang, `${ns}.json`), errors);
    }
    const where = `${localeRoot}/*/${ns}.json`;
    const keys = new Set(Object.values(catalogs).flatMap((c) => (c ? Object.keys(c) : [])));
    for (const key of [...keys].sort()) {
      if (!key.startsWith(`${ns}.`)) errors.push(`${where}: "${key}" does not start with "${ns}."`);
      const present = LANGUAGES.filter((lang) => catalogs[lang] && key in catalogs[lang]);
      for (const lang of LANGUAGES) {
        if (catalogs[lang] && !(key in catalogs[lang])) errors.push(`${where}: "${key}" has no ${lang} text`);
      }
      for (const lang of present) checkValue(where, lang, key, catalogs[lang][key], errors);
      if (present.length === LANGUAGES.length) {
        const [a, b] = present.map((lang) => catalogs[lang][key]);
        if (isPlural(a) !== isPlural(b)) {
          errors.push(`${where}: "${key}" is plural in one language and plain text in the other`);
        }
        const [pa, pb] = [paramsOf(a), paramsOf(b)];
        const differ = [...pa].filter((p) => !pb.has(p)).concat([...pb].filter((p) => !pa.has(p)));
        if (differ.length) {
          errors.push(`${where}: "${key}" has {${differ.join('}, {')}} in one language only`);
        }
      }
    }
  }
}

// ─── The Arabic still written in the code ──────────────────────────────────

/** The code with its comments blanked out (strings, templates and regular
 *  expressions kept), line breaks preserved. */
export function stripJsComments(code) {
  let out = '';
  let i = 0;
  let lastSignificant = '';
  const regexMayFollow = () => lastSignificant === '' || /[(,=:[!&|?{};+\-*%<>~^]/u.test(lastSignificant);
  while (i < code.length) {
    const c = code[i];
    const next = code[i + 1];
    if (c === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? code.length : end + 2;
      out += code.slice(i, stop).replace(/[^\n]/gu, '');
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === '`' || (c === '/' && regexMayFollow())) {
      let j = i + 1;
      let inClass = false;
      while (j < code.length) {
        const d = code[j];
        if (d === '\\') {
          j += 2;
          continue;
        }
        if (c === '/') {
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
          else if (d === '\n') break;
        } else if (d === c) break;
        else if (d === '\n' && c !== '`') break;
        j += 1;
      }
      out += code.slice(i, j + 1);
      lastSignificant = c;
      i = j + 1;
      continue;
    }
    out += c;
    if (!/\s/u.test(c)) lastSignificant = c;
    i += 1;
  }
  return out;
}

const stripHtmlComments = (html) => html.replace(/<!--[\s\S]*?-->/gu, (m) => m.replace(/[^\n]/gu, ''));

/** Lines of code (comments aside) that hold Arabic letters. */
export function arabicLines(file, text) {
  const code = file.endsWith('.html') ? stripHtmlComments(text) : stripJsComments(text);
  return code.split('\n').filter((line) => ARABIC_LETTER.test(line)).length;
}

function codeFiles(root) {
  const found = [];
  const src = path.join(root, 'src');
  if (!existsSync(src)) return found;
  for (const name of readdirSync(src)) {
    if (name.endsWith('.html')) found.push(`src/${name}`);
  }
  const walk = (relative) => {
    const dir = path.join(root, relative);
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const child = `${relative}/${name}`;
      if (statSync(path.join(root, child)).isDirectory()) walk(child);
      else if (name.endsWith('.js')) found.push(child);
    }
  };
  walk('src/js');
  return found.sort();
}

export function arabicCounts(root) {
  return Object.fromEntries(
    codeFiles(root).map((file) => [file, arabicLines(file, readFileSync(path.join(root, file), 'utf8'))])
  );
}

function readBaseline(root) {
  const file = path.join(root, BASELINE);
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, 'utf8')).files ?? {};
}

function checkBaseline(root, errors) {
  const baseline = readBaseline(root);
  for (const [file, count] of Object.entries(arabicCounts(root))) {
    const allowed = baseline[file] ?? 0;
    if (count > allowed) {
      errors.push(
        `${file}: ${count} lines of Arabic text in code, the baseline allows ${allowed}; move the new text to src/locales`
      );
    }
  }
}

/** Writes the counts that went down (all of them, the first time); refuses
 *  while any went up. */
export function lowerBaseline(root) {
  const first = !existsSync(path.join(root, BASELINE));
  const baseline = readBaseline(root);
  const counts = arabicCounts(root);
  const raised = first ? [] : Object.entries(counts).filter(([file, count]) => count > (baseline[file] ?? 0));
  if (raised.length) return raised.map(([file]) => `${file}: above the baseline; it is never raised`);
  const files = Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
  const body = {
    about:
      'Lines of Arabic text still written in src/js/** and src/*.html, per file (scripts/i18n-check.mjs). Lowered as text moves to src/locales; never raised.',
    files,
  };
  writeFileSync(path.join(root, BASELINE), `${JSON.stringify(body, null, 2)}\n`);
  return [];
}

export function runCheck(root) {
  const errors = [];
  for (const localeRoot of LOCALE_ROOTS) checkLocales(root, localeRoot, errors);
  checkBaseline(root, errors);
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const rootArg = args.find((a) => a.startsWith('--root='));
  const root = rootArg
    ? path.resolve(rootArg.slice('--root='.length))
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const unknown = args.filter((a) => a !== '--lower-baseline' && a !== rootArg);
  if (unknown.length) {
    console.error(`i18n-check: unknown argument ${unknown.join(' ')}`);
    process.exit(2);
  }
  const errors = args.includes('--lower-baseline') ? lowerBaseline(root) : runCheck(root);
  if (errors.length) {
    for (const line of errors) console.error(`i18n-check: ${line}`);
    process.exit(1);
  }
  console.log('i18n-check: the two languages agree');
}

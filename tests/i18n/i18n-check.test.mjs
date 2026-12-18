// scripts/i18n-check.mjs (i18n-contract §5): passes on the tree as it is,
// and fails on a made-up project that breaks each rule in turn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { arabicLines, runCheck } from '../../scripts/i18n-check.mjs';

const project = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const script = path.join(project, 'scripts/i18n-check.mjs');

const AR_ITEMS = { zero: 'لا عناصر', one: 'عنصر واحد', two: 'عنصران', few: '{n} عناصر', many: '{n} عنصرًا', other: '{n} عنصر' };
const EN_ITEMS = { one: '1 item', other: '{n} items' };

/** A tree with src/locales and src/js as `files` says (path → content). */
function project_(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'raff-i18n-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

const good = () => ({
  'src/locales/ar/core.json': { 'core.greeting': 'مرحبًا يا {name}', 'core.count.items': AR_ITEMS },
  'src/locales/en/core.json': { 'core.greeting': 'Hello, {name}', 'core.count.items': EN_ITEMS },
  'src/js/page.js': "// تعليق عربي لا يُعدّ\nexport const x = 'نص';\n",
  'scripts/i18n-baseline.json': { files: { 'src/js/page.js': 1 } },
});

test('the real tree passes, run as npm test runs it', () => {
  const out = execFileSync(process.execPath, [script], { cwd: project, encoding: 'utf8' });
  assert.match(out, /agree/u);
});

test('a well-formed made-up project passes', (t) => {
  assert.deepEqual(runCheck(project_(t, good())), []);
});

test('a key in one language only fails, and the CLI exits non-zero', (t) => {
  const files = good();
  files['src/locales/en/core.json'] = { 'core.count.items': EN_ITEMS };
  const root = project_(t, files);
  assert.match(runCheck(root).join('\n'), /"core\.greeting" has no en text/u);
  assert.throws(() => execFileSync(process.execPath, [script, `--root=${root}`], { stdio: 'pipe' }));
});

test('a namespace file in one language only fails', (t) => {
  const files = good();
  files['src/locales/ar/panel.json'] = { 'panel.title': 'رفّ' };
  assert.match(runCheck(project_(t, files)).join('\n'), /en\/panel\.json is missing/u);
});

test('a different {param} fails', (t) => {
  const files = good();
  files['src/locales/en/core.json'] = { 'core.greeting': 'Hello, {who}', 'core.count.items': EN_ITEMS };
  assert.match(runCheck(project_(t, files)).join('\n'), /"core\.greeting" has \{.*\} in one language only/u);
});

test('a missing plural form fails, in either language', (t) => {
  const ar = good();
  const { many, ...arShort } = AR_ITEMS;
  ar['src/locales/ar/core.json'] = { 'core.greeting': 'مرحبًا يا {name}', 'core.count.items': arShort };
  assert.match(runCheck(project_(t, ar)).join('\n'), /lacks the plural form "many"/u);

  const en = good();
  en['src/locales/en/core.json'] = { 'core.greeting': 'Hello, {name}', 'core.count.items': { other: '{n} items' } };
  assert.match(runCheck(project_(t, en)).join('\n'), /in en lacks the plural form "one"/u);
});

test('an empty value, or a key outside its namespace, fails', (t) => {
  const files = good();
  files['src/locales/ar/core.json'] = { 'core.greeting': ' ', 'core.count.items': AR_ITEMS, 'panel.stray': 'س' };
  files['src/locales/en/core.json'] = { 'core.greeting': 'Hello, {name}', 'core.count.items': EN_ITEMS, 'panel.stray': 'x' };
  const errors = runCheck(project_(t, files)).join('\n');
  assert.match(errors, /"core\.greeting" is empty in ar/u);
  assert.match(errors, /"panel\.stray" does not start with "core\."/u);
});

test('a new Arabic literal in the code fails; one in a comment does not', (t) => {
  const files = good();
  files['src/js/page.js'] += "export const y = 'نص جديد';\n";
  assert.match(runCheck(project_(t, files)).join('\n'), /src\/js\/page\.js: 2 lines of Arabic text/u);

  const commented = good();
  commented['src/js/page.js'] += '/* شرح\n   طويل */\n// «سطر»\n';
  assert.deepEqual(runCheck(project_(t, commented)), []);

  const html = good();
  html['src/page.html'] = '<!-- تعليق -->\n<p>نص</p>\n';
  assert.match(runCheck(project_(t, html)).join('\n'), /src\/page\.html: 1 lines/u);
});

test('counting skips comments but not strings that look like them', () => {
  const code = [
    "const url = 'https://example.com'; // تعليق",
    "const s = '// ليس تعليقًا';",
    'const re = /[ء-ي]/u;',
    '/* عربي */ const t = `قالب ${1}`;',
  ].join('\n');
  assert.equal(arabicLines('x.js', code), 3);
});

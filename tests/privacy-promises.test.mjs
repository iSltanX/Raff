// What رفّ promises about the network has to stay true. Once a report can be
// sent — only after the user previews and confirms it — "local-only" and "the
// only connection is the update check" stop being accurate, wherever they are
// written. Clipboard content still never leaves the machine; that promise stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '..', file), 'utf8');
// Booleans, not `doesNotMatch(longText, …)`: a failed assertion carrying a whole
// README as `actual` stalls node 20's TAP reporter for minutes.
const absent = (text, pattern, where) => assert.ok(!pattern.test(text), `${where} still says ${pattern}`);
const present = (text, pattern, where) => assert.ok(pattern.test(text), `${where} no longer says ${pattern}`);

test('no surface claims رفّ never uses the network', () => {
  const readme = read('README.md');
  absent(readme, /الاتصال الوحيد هو التحقق من التحديثات/u, 'README privacy line');
  absent(readme, /badge\/local--only/u, 'README badge');

  absent(read('src/firstrun.html'), /لا يُغادر شيء من بياناتك جهازك/u, 'welcome');
  absent(read('src/js/diag.js'), /zero-network/u, 'diag.js comment');
  absent(read('src-tauri/src/main.rs'), /zero network/iu, 'main.rs header');

  absent(JSON.parse(read('package.json')).description, /local-only/u, 'package.json');
  const cargoDescription = read('src-tauri/Cargo.toml').match(/^description = "([^"]*)"/mu)?.[1] ?? '';
  absent(cargoDescription, /local-only/u, 'Cargo.toml');
});

test('the clipboard promise itself is still made', () => {
  present(read('README.md'), /ما تنسخه لا يغادر جهازك/u, 'README');
});

test('nothing a launch was handed is logged', () => {
  // A relaunch forwards its arguments to the running رفّ; the log line that
  // records it says so without them (audit 2026-10-21 §٤-هـ). Release builds
  // keep stderr, so it is held to the same rule as clipboard content.
  const main = readFileSync(new URL('../src-tauri/src/main.rs', import.meta.url), 'utf8');
  for (const line of main.split('\n').filter((l) => /eprintln!/u.test(l))) {
    assert.doesNotMatch(line, /argv|args|_cwd/u, line.trim());
  }
});

test('the policy says nothing is saved before «ابدأ الحفظ»', () => {
  // A new install starts with capture off (storage.rs) and only a yes turns it
  // on (consent.rs). While that holds, PRIVACY.md says so; an update keeps the
  // choice made before it.
  const storage = read('src-tauri/src/storage.rs');
  const consent = read('src-tauri/src/consent.rs');
  assert.ok(
    /capture_enabled: false/u.test(storage) && /fn hold_until_answered/u.test(consent),
    'the behaviour these sentences describe changed: update PRIVACY.md with it'
  );
  const privacy = read('PRIVACY.md');
  present(privacy, /لا يحفظ رفّ شيئًا في أول تشغيل قبل أن تختار «ابدأ الحفظ»/u, 'PRIVACY.md');
  present(privacy, /من أول نسخ بعد موافقتك/u, 'PRIVACY.md');
  present(privacy, /«جرّب بأمثلة» لا يحفظ شيئًا/u, 'PRIVACY.md');
  present(privacy, /التحديث لا يغيّر اختيارك السابق/u, 'PRIVACY.md');
  absent(privacy, /قبل أن تجيب سؤال الترحيب/u, 'PRIVACY.md');
});

// IMP-05, 5.3: «تصدير…» and «استيراد…» in Settings › الالتقاط › النسخ الاحتياطي.
// Rust runs the native panels, seals and opens the file; Settings asks what
// goes in and for the password, says what happened in words, and saves an
// imported file's settings through its own path — which refuses a bad
// shortcut as it always does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const settingsHtml = readFileSync(path.join(here, '../src/settings.html'), 'utf8');

const SETTINGS = {
  hotkey: 'shift+super+v',
  launchAtLogin: false,
  historyLimit: 500,
  captureEnabled: true,
  respectConcealed: true,
  excludedApps: ['com.apple.Notes'],
  learningEnabled: true,
  firstRunShown: true,
  appearance: 'light',
  followSystem: true,
};

const flush = async (times = 14) => {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/** Mirrors `validate_settings`: a bundle id may not be empty, over-long, or
 *  carry whitespace or control characters. */
const REJECTED = new RegExp('[\\s\\u0000-\\u001f]', 'u');

let nextExport = null;
let nextInspect = null;
let nextImport = null;
let nextUnlock = null;

async function mount() {
  let settings = structuredClone(SETTINGS);
  const calls = [];
  const dom = new JSDOM(settingsHtml, { url: 'http://localhost/settings.html' });
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.matchMedia = () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;

  dom.window.__TAURI__ = {
    core: {
      invoke(command, args) {
        calls.push({ command, args });
        if (command === 'get_settings') {
          return Promise.resolve({
            settings: structuredClone(settings),
            axTrusted: true,
            version: '5.0.1',
            captureAlive: true,
          });
        }
        if (command === 'update_settings') {
          if (args.settings.hotkey === 'alt+super+space') return Promise.reject('raff/hotkey-unavailable');
          const bad = (args.settings.excludedApps ?? []).some(
            (id) => !id || REJECTED.test(id) || id.length > 200
          );
          if (bad) return Promise.reject('قائمة التطبيقات المستثناة غير صالحة');
          settings = { ...settings, ...structuredClone(args.settings) };
          return Promise.resolve(null);
        }
        if (command === 'list_running_apps') return Promise.resolve([]);
        if (command === 'export_backup') return Promise.resolve(nextExport);
        // Fix 1: the file is read first, and its items added by its token.
        if (command === 'inspect_backup') return Promise.resolve(nextInspect);
        if (command === 'import_backup') return Promise.resolve(nextImport);
        // 5.3: a sealed file opens with its password, or is forgotten.
        if (command === 'unlock_backup') return nextUnlock(args);
        if (command === 'discard_backup') return Promise.resolve(null);
        if (command === 'learning_summary') return Promise.resolve([]);
        if (command === 'consume_update_intent') return Promise.resolve(false);
        return Promise.resolve(null);
      },
    },
    event: { listen: () => Promise.resolve(() => {}) },
  };

  await import('../src/js/settings.js?backup');
  await flush();
  return { dom, calls, current: () => structuredClone(settings) };
}

test('settings: backup and restore say what they did', async (t) => {
  const { dom, calls, current } = await mount();
  const doc = dom.window.document;
  const status = doc.getElementById('backup-status');
  const click = async (id) => {
    doc.getElementById(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush();
  };
  const saves = () => calls.filter((c) => c.command === 'update_settings').map((c) => c.args.settings);
  /** A file read (`inspect`), then «استيراد» in its dialog; `result` is what
   *  adding its pinned items answers. */
  const importFile = async (inspect, result, { accept = true } = {}) => {
    nextInspect = { chosen: true, token: 'file-1', racksInFile: true, ...inspect };
    nextImport = { imported: true, ...result, settings: inspect.settings };
    await click('import-backup');
    assert.equal(doc.getElementById('import-overlay').hidden, false, 'the dialog shows the file first');
    await click(accept ? 'import-accept' : 'import-cancel');
  };

  const type = async (id, text) => {
    const input = doc.getElementById(id);
    input.value = text;
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await flush();
  };
  const press = async (id, key) => {
    doc.getElementById(id).dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
    await flush();
  };
  const exports = () => calls.filter((c) => c.command === 'export_backup');
  /** «تصدير…», the password twice, «صدّر…»: what Rust was asked. */
  const exportWith = async (result, password = 'كلمة سرّ طويلة') => {
    nextExport = result;
    await click('export-backup');
    await type('backup-password', password);
    await type('backup-password-again', password);
    await click('backup-export-accept');
    return exports().at(-1)?.args;
  };

  await t.test('the buttons say what they export and import; the row says the file is sealed', () => {
    assert.equal(doc.getElementById('export-backup').getAttribute('aria-label'), 'تصدير نسخة احتياطية…');
    assert.equal(doc.getElementById('import-backup').getAttribute('aria-label'), 'استيراد نسخة احتياطية…');
    assert.equal(status.previousElementSibling.textContent, 'نسخة احتياطية مشفّرة في ملف');
    assert.match(status.textContent, /تحميها بكلمة مرور/u);
    assert.match(status.textContent, /ولا شيء مما على الرفوف/u);
  });

  await t.test('export: the parts are chosen first, and «صدّر…» waits for a password typed twice', async () => {
    const before = exports().length;
    await click('export-backup');
    const overlay = doc.getElementById('backup-export-overlay');
    assert.equal(overlay.hidden, false, 'the dialog, before any panel');
    assert.equal(exports().length, before, 'nothing asked of Rust yet');
    const checked = (part) => doc.getElementById(`backup-part-${part}`).getAttribute('aria-checked');
    assert.deepEqual(
      ['pinned', 'pictures', 'transforms', 'settings'].map(checked),
      ['true', 'false', 'true', 'true'],
      'everything but the pictures, which make it large'
    );
    assert.equal(doc.activeElement.id, 'backup-part-pinned', 'the keyboard starts on the first part');
    assert.match(doc.getElementById('backup-export-intro').textContent, /ولا شيء مما على الرفوف، المقفلة والمؤقتة منها أيضًا/u);
    const accept = doc.getElementById('backup-export-accept');
    const hint = doc.getElementById('backup-password-hint');
    assert.equal(accept.disabled, true);
    assert.match(hint.textContent, /ثمانية محارف على الأقل/u);
    await type('backup-password', 'قصيرة');
    assert.equal(hint.textContent, 'كلمة المرور أقصر من ثمانية محارف.');
    assert.equal(accept.disabled, true);
    await type('backup-password', 'كلمة سرّ طويلة');
    await type('backup-password-again', 'كلمة سر طويلة');
    assert.equal(hint.textContent, 'الكلمتان مختلفتان.');
    assert.equal(accept.disabled, true);
    await type('backup-password-again', 'كلمة سرّ طويلة');
    assert.equal(accept.disabled, false);
    for (const part of ['pinned', 'transforms', 'settings']) await click(`backup-part-${part}`);
    assert.equal(accept.disabled, true, 'nothing chosen');
    assert.equal(hint.textContent, 'اختر شيئًا يدخل الملف.');
    for (const part of ['pinned', 'pictures', 'settings']) await click(`backup-part-${part}`);
    assert.equal(accept.disabled, false);
    // Escape: nothing exported, and the fields are emptied.
    await press('backup-password', 'Escape');
    assert.equal(overlay.hidden, true);
    assert.equal(exports().length, before);
    assert.equal(doc.getElementById('backup-password').value, '');
    assert.equal(doc.getElementById('backup-password-again').value, '');
  });

  await t.test('export: what was chosen and the password, NFC, go to Rust once; the fields are emptied', async () => {
    nextExport = { saved: true, items: 3, pictures: 2, picturesLeft: 0, templates: 1, transforms: 0, settings: true };
    await click('export-backup');
    const decomposed = 'ا\u0653خر كلمة سر'.normalize('NFD');
    await type('backup-password', decomposed);
    await press('backup-password', 'Enter');
    assert.equal(doc.activeElement.id, 'backup-password-again', 'Return moves to the second field');
    await type('backup-password-again', decomposed);
    await press('backup-password-again', 'Enter');
    const sent = exports().at(-1).args;
    assert.deepEqual(sent.parts, { pinned: true, pictures: true, transforms: false, settings: true });
    assert.equal(sent.password, decomposed.normalize('NFC'));
    assert.notEqual(sent.password, decomposed);
    assert.equal(doc.getElementById('backup-password').value, '');
    assert.equal(doc.getElementById('backup-password-again').value, '');
    assert.equal(
      status.textContent,
      'صُدّرت نسخة مشفّرة فيها 3 عناصر من المثبّتات وقالب واحد وصورتان والإعدادات.'
    );
    assert.equal(status.classList.contains('error'), false);
  });

  await t.test('export: counted as Arabic counts, and the pictures left out', async () => {
    for (const [items, said] of [
      [1, 'عنصر واحد من المثبّتات'],
      [2, 'عنصران من المثبّتات'],
      [12, '12 عنصرًا من المثبّتات'],
    ]) {
      await exportWith({ saved: true, items, pictures: 0, picturesLeft: 0, templates: 0, transforms: 0, settings: false });
      assert.equal(status.textContent, `صُدّرت نسخة مشفّرة فيها ${said}.`);
    }
    await exportWith({ saved: true, items: 0, pictures: 0, picturesLeft: 2, templates: 0, transforms: 4, settings: false });
    assert.match(status.textContent, /فيها 4 تحويلات\./u);
    assert.match(status.textContent, /وبقيت صور مثبّتة خارجها \(2\)/u);
    await exportWith({ saved: true, items: 0, pictures: 0, picturesLeft: 0, templates: 0, transforms: 0, settings: false });
    assert.equal(status.textContent, 'صُدّرت نسخة مشفّرة، ولم يكن فيما اخترته شيء يدخلها.');
  });

  await t.test('a cancelled panel says nothing', async () => {
    status.textContent = '';
    await exportWith({ saved: false });
    assert.equal(status.textContent, '');
  });

  await t.test('a password Rust refuses is said, as an error', async () => {
    const invoke = dom.window.__TAURI__.core.invoke;
    dom.window.__TAURI__.core.invoke = (command, args) =>
      command === 'export_backup' ? Promise.reject('raff/backup-password-short') : invoke(command, args);
    await exportWith(null);
    assert.equal(status.textContent, 'كلمة المرور أقصر من ثمانية محارف. لم يُصدَّر شيء.');
    assert.equal(status.classList.contains('error'), true);
    dom.window.__TAURI__.core.invoke = invoke;
  });

  await t.test('import: what was added and skipped; preferences only, privacy kept', async () => {
    const before = saves().length;
    await importFile({
      pinned: 8,
      newPinned: 5,
      settings: {
        ...SETTINGS,
        // Preferences: applied.
        appearance: 'dark',
        learningEnabled: false,
        // This device's: kept as they are here.
        historyLimit: 50,
        retentionDays: 1,
        captureEnabled: false,
        respectConcealed: false,
        firstRunShown: false,
        // Exclusions only ever grow.
        excludedApps: ['com.example.vault'],
      },
    }, { added: 5, skipped: 3 });
    assert.deepEqual(calls.filter((c) => c.command === 'import_backup').at(-1).args, { token: 'file-1', pinned: true });
    assert.match(status.textContent, /أُضيف 5 عناصر/u);
    assert.match(status.textContent, /تُخطّي ما كان موجودًا من قبل \(3\)/u);
    assert.match(status.textContent, /وطُبّقت تفضيلاته/u);
    const sent = saves().slice(before);
    assert.equal(sent.length, 1, 'one save, the hotkey being unchanged');
    assert.deepEqual(Object.keys(sent[0]).sort(), ['appearance', 'excludedApps', 'learningEnabled']);
    assert.deepEqual(sent[0].excludedApps, ['com.apple.Notes', 'com.example.vault'], 'added to, never replaced');
    const now = current();
    assert.equal(now.historyLimit, SETTINGS.historyLimit ?? now.historyLimit);
    assert.equal(now.captureEnabled, true);
    assert.equal(now.respectConcealed, true);
    assert.equal(now.appearance, 'dark');
  });

  await t.test('a hotkey this Mac refuses is left out, and only it', async () => {
    const before = saves().length;
    await importFile(
      {
        pinned: 1,
        newPinned: 1,
        settings: { ...SETTINGS, hotkey: 'alt+super+space', appearance: 'light', followSystem: false },
      },
      { added: 1, skipped: 0 }
    );
    const sent = saves().slice(before);
    assert.equal(sent[0].hotkey, undefined, 'the preferences go first, without the hotkey');
    assert.equal(sent[0].followSystem, false);
    assert.equal(current().followSystem, false, 'applied although the hotkey is refused');
    assert.equal(sent[1].hotkey, 'alt+super+space', 'then the hotkey alone');
    assert.match(status.textContent, /أُضيف عنصر واحد/u);
    assert.match(status.textContent, /ولم يُطبَّق اختصاره/u);
  });

  await t.test('nothing new: «استيراد» waits, and cancelling says nothing was imported', async () => {
    const imports = calls.filter((c) => c.command === 'import_backup').length;
    await importFile({ pinned: 2, newPinned: 0, settings: current() }, { added: 0, skipped: 2 }, { accept: false });
    assert.equal(doc.getElementById('import-accept').disabled, true);
    assert.equal(doc.getElementById('import-pinned').disabled, true);
    assert.match(doc.getElementById('import-pinned-sub').textContent, /على رفّك بالفعل/u);
    assert.equal(calls.filter((c) => c.command === 'import_backup').length, imports);
    assert.match(status.textContent, /لم يُستورد شيء/u);
  });

  await t.test('a file that is not a backup is said to be one, as an error', async () => {
    nextImport = null;
    const invoke = dom.window.__TAURI__.core.invoke;
    dom.window.__TAURI__.core.invoke = (command, args) =>
      command === 'inspect_backup' ? Promise.reject('raff/backup-invalid') : invoke(command, args);
    await click('import-backup');
    assert.equal(status.textContent, 'ليس ملف نسخة احتياطية من رفّ، أو أنه تالف. لم يُستورد شيء.');
    assert.equal(status.classList.contains('error'), true);
    dom.window.__TAURI__.core.invoke = (command, args) =>
      command === 'inspect_backup' ? Promise.reject('raff/backup-newer') : invoke(command, args);
    await click('import-backup');
    assert.match(status.textContent, /من إصدار أحدث من رفّ/u);
    dom.window.__TAURI__.core.invoke = invoke;
    await exportWith({ saved: true, items: 1, pictures: 0, picturesLeft: 0, templates: 0, transforms: 0, settings: true });
    assert.equal(status.classList.contains('error'), false, 'success clears the error look');
  });

  await t.test('while one runs, both wait', async () => {
    let release;
    const invoke = dom.window.__TAURI__.core.invoke;
    dom.window.__TAURI__.core.invoke = (command, args) =>
      command === 'export_backup'
        ? new Promise((resolve) => { release = () => resolve({ saved: false }); })
        : invoke(command, args);
    doc.getElementById('export-backup').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush();
    await type('backup-password', '12345678');
    await type('backup-password-again', '12345678');
    doc.getElementById('backup-export-accept').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush(3);
    const group = doc.getElementById('export-backup').parentElement;
    assert.equal(group.getAttribute('aria-busy'), 'true');
    const imports = calls.filter((c) => c.command === 'inspect_backup').length;
    doc.getElementById('import-backup').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush(3);
    assert.equal(calls.filter((c) => c.command === 'inspect_backup').length, imports, 'the other waits');
    release();
    await flush();
    assert.equal(group.hasAttribute('aria-busy'), false);
    dom.window.__TAURI__.core.invoke = invoke;
  });

  /** A sealed file: `inspect_backup` says locked; `unlock_backup` opens it
   *  with `password` and answers `opened`. */
  const sealedFile = (opened, password = 'كلمة السر الصحيحة') => {
    nextInspect = { chosen: true, token: 'sealed-1', encrypted: true, locked: true };
    nextUnlock = (args) =>
      args.password === password
        ? Promise.resolve({ chosen: true, token: 'sealed-1', encrypted: true, locked: false, racksInFile: true, ...opened })
        : Promise.reject('raff/backup-wrong-password');
  };
  const of = (command) => calls.filter((c) => c.command === command);

  await t.test('import, sealed: the password first; a wrong one says so and asks again', async () => {
    sealedFile({
      parts: { pinned: true, pictures: true, settings: true, transforms: true },
      pinned: 2, newPinned: 1, templates: 1, newTemplates: 1,
      pictures: 2, newPictures: 2, transforms: 3, newTransforms: 2,
      settings: { ...current(), appearance: 'dark' },
    });
    nextImport = {
      imported: true, added: 1, skipped: 1, templatesAdded: 1,
      picturesAdded: 2, picturesSkipped: 0, transformsAdded: 2, transformsSkipped: 1,
      settings: { ...current(), appearance: 'dark' },
    };
    const imports = of('import_backup').length;
    await click('import-backup');
    const unlock = doc.getElementById('backup-unlock-overlay');
    assert.equal(unlock.hidden, false, 'the password, before anything is shown');
    assert.equal(doc.getElementById('import-overlay').hidden, true);
    assert.equal(doc.activeElement.id, 'backup-unlock-password');
    assert.equal(doc.getElementById('backup-unlock-accept').disabled, true, 'waits for a password');
    await type('backup-unlock-password', 'كلمة خاطئة');
    await press('backup-unlock-password', 'Enter');
    assert.equal(of('unlock_backup').at(-1).args.password, 'كلمة خاطئة');
    assert.equal(unlock.hidden, false, 'asked again');
    assert.equal(doc.getElementById('backup-unlock-password').value, '', 'the field is emptied');
    assert.match(doc.getElementById('backup-unlock-error').textContent, /كلمة المرور غير صحيحة، أو أن الملف تغيّر بعد تصديره/u);
    await type('backup-unlock-password', 'كلمة السر الصحيحة');
    await click('backup-unlock-accept');
    assert.equal(unlock.hidden, true);
    assert.equal(doc.getElementById('import-overlay').hidden, false, 'then what it holds');
    assert.equal(
      doc.getElementById('import-file-line').textContent,
      'نسخة مشفّرة فُتحت بكلمة مرورها، فيها عنصران من المثبّتات وقالب واحد وصورتان و3 تحويلات والإعدادات.'
    );
    const shown = (id) => !doc.getElementById(id).closest('.row').hidden;
    assert.ok(shown('import-pictures') && shown('import-transforms'));
    assert.match(doc.getElementById('import-pinned-sub').textContent, /ومعها قالب واحد\./u);
    assert.equal(doc.getElementById('import-pictures-sub').textContent, 'يضيف ما ليس على رفّك منها: صورتان.');
    assert.match(doc.getElementById('import-transforms-sub').textContent, /تحويلان\. وما يأخذ اختصارًا مستعملًا هنا يُضاف بلا اختصار/u);
    await click('import-transforms'); // not the transforms
    await click('import-accept');
    assert.equal(of('import_backup').length, imports + 1);
    assert.deepEqual(of('import_backup').at(-1).args, { token: 'sealed-1', pinned: true, pictures: true, transforms: false });
    assert.match(status.textContent, /أُضيف عنصر واحد، وتُخطّي ما كان موجودًا من قبل \(1\)\. ومعها قالب واحد\. وأُضيفت صورتان\. ولم تُستورد التحويلات\./u);
    assert.equal(of('discard_backup').length, 0, 'imported: Rust took it');
  });

  await t.test('import, sealed: cancelling the password, or the dialog after it, forgets the file', async () => {
    sealedFile({ parts: { pinned: true, pictures: false, settings: false, transforms: false }, pinned: 1, newPinned: 1 });
    const imports = of('import_backup').length;
    const discards = of('discard_backup').length;
    await click('import-backup');
    await press('backup-unlock-password', 'Escape');
    assert.equal(of('discard_backup').length, discards + 1);
    assert.deepEqual(of('discard_backup').at(-1).args, { token: 'sealed-1' });
    assert.match(status.textContent, /لم يُستورد شيء/u);

    await click('import-backup');
    await type('backup-unlock-password', 'كلمة السر الصحيحة');
    await click('backup-unlock-accept');
    // Exported without settings: neither group can be chosen, and says why.
    assert.equal(doc.getElementById('import-preferences').disabled, true);
    assert.equal(doc.getElementById('import-preferences-sub').textContent, 'صُدّر الملف بلا إعدادات.');
    assert.equal(doc.getElementById('import-racks').disabled, true);
    assert.match(doc.getElementById('import-racks-sub').textContent, /فتبقى رفوفك كما هي/u);
    assert.ok(doc.getElementById('import-pictures').closest('.row').hidden, 'no pictures part: no row');
    await click('import-cancel');
    assert.equal(of('discard_backup').length, discards + 2);
    assert.equal(of('import_backup').length, imports, 'nothing imported');
    assert.match(status.textContent, /لم يُستورد شيء/u);
  });

  await t.test('import, sealed: a damaged file is said as such, and forgotten', async () => {
    nextInspect = { chosen: true, token: 'sealed-2', encrypted: true, locked: true };
    nextUnlock = () => Promise.reject('raff/backup-invalid');
    const discards = of('discard_backup').length;
    await click('import-backup');
    await type('backup-unlock-password', 'أي كلمة طويلة');
    await click('backup-unlock-accept');
    assert.equal(doc.getElementById('backup-unlock-overlay').hidden, true);
    assert.equal(status.textContent, 'ليس ملف نسخة احتياطية من رفّ، أو أنه تالف. لم يُستورد شيء.');
    assert.equal(status.classList.contains('error'), true);
    assert.equal(of('discard_backup').length, discards + 1);
  });

  await t.test('import, an older plain file: said to be unencrypted, and read as before', async () => {
    nextInspect = { chosen: true, token: 'plain-1', encrypted: false, locked: false, racksInFile: true, pinned: 1, newPinned: 1, settings: current() };
    nextImport = { imported: true, added: 1, skipped: 0, settings: current() };
    await click('import-backup');
    assert.equal(doc.getElementById('backup-unlock-overlay').hidden, true, 'no password');
    assert.match(doc.getElementById('import-file-line').textContent, /نسخة قديمة غير مشفّرة: يقرؤها كل من يصل إلى الملف/u);
    await click('import-accept');
    assert.deepEqual(of('import_backup').at(-1).args, { token: 'plain-1', pinned: true });
    assert.match(status.textContent, /أُضيف عنصر واحد/u);
  });

  await t.test('review (5, 6): a password over the limit says so; «صدّر…» is checked again, not only by its button', async () => {
    const before = exports().length;
    await click('export-backup');
    await type('backup-password', 'x'.repeat(1025));
    assert.equal(doc.getElementById('backup-password-hint').textContent, 'كلمة المرور أطول من الحد.');
    assert.equal(doc.getElementById('backup-export-accept').disabled, true);
    // Two that differ, the button forced on: still nothing goes to Rust.
    await type('backup-password', 'كلمة سرّ طويلة');
    await type('backup-password-again', 'كلمة أخرى طويلة');
    doc.getElementById('backup-export-accept').disabled = false;
    await click('backup-export-accept');
    assert.equal(doc.getElementById('backup-export-overlay').hidden, true);
    assert.equal(exports().length, before, 'not exported');
    assert.equal(doc.getElementById('backup-password').value, '', 'and the fields are emptied');
    const invoke = dom.window.__TAURI__.core.invoke;
    dom.window.__TAURI__.core.invoke = (command, args) =>
      command === 'export_backup' ? Promise.reject('raff/backup-password-long') : invoke(command, args);
    await exportWith(null);
    assert.equal(status.textContent, 'كلمة المرور أطول من الحد. لم يُصدَّر شيء.');
    dom.window.__TAURI__.core.invoke = invoke;
  });

  await t.test('review (10): an older plain file cancelled is forgotten too', async () => {
    nextInspect = { chosen: true, token: 'plain-2', encrypted: false, locked: false, racksInFile: true, pinned: 1, newPinned: 1, settings: current() };
    const discards = of('discard_backup').length;
    await click('import-backup');
    await click('import-cancel');
    assert.equal(of('discard_backup').length, discards + 1);
    assert.deepEqual(of('discard_backup').at(-1).args, { token: 'plain-2' });
  });
});

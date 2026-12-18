// «الرفوف» in Settings (المرحلة ١١، م-ر٢): the tab takes «التعلّم»'s place
// (ت١٠٨), whose three rows move to the end of «الالتقاط»; a card per rack
// with its shortcuts, its content and «أفرغ»; the recorder asks Rust first
// (`check_hotkey`), refuses what Rust refuses and saves what it only warns
// about; VoiceOver's warning and its one-button way out (ت٩٤، ت٩٩); the
// shortcuts that did not register at launch; «أعد حافظة النظام» and «بلا
// استعادة» (ت١١٠); the paste permission's words in «الالتقاط» (ت٩٥); and a
// backup's shortcuts applied a rack at a time (ت١١٨).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const settingsHtml = readFileSync(path.join(here, '../src/settings.html'), 'utf8');

const defaults = (n) => ({ copy: `ctrl+alt+shift+${n}`, paste: `ctrl+alt+${n}` });
const nine = () => Array.from({ length: 9 }, (_, i) => defaults(i + 1));

const SETTINGS = {
  hotkey: 'shift+super+v',
  launchAtLogin: false,
  historyLimit: 500,
  captureEnabled: true,
  respectConcealed: true,
  excludedApps: [],
  learningEnabled: true,
  firstRunShown: true,
  appearance: 'light',
  followSystem: true,
  retentionDays: 0,
  racks: { enabled: true, count: 3, shortcuts: nine(), restoreClipboard: true, noRestoreApps: [] },
};

const flush = async (times = 16) => {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

function backend() {
  const state = {
    settings: structuredClone(SETTINGS),
    axTrusted: false,
    voiceOver: true,
    rackShortcutsOff: [{ kind: 'copy', n: 2 }],
    unreadableRacks: false,
    pastePermissionNeeded: true,
    racks: new Map([
      [1, { type: 'text', text: 'عنوان المكتب: طريق الملك فهد', sourceApp: 'الملاحظات', placedAt: Date.now() - 3 * 60_000, hasImage: false }],
    ]),
  };
  const calls = [];
  const listeners = new Map();
  let check = () => [];
  let refuse = () => null;
  let nextImport = null;
  const emit = (event) => {
    for (const handler of listeners.get(event) ?? []) handler({ event, payload: null });
  };
  const tauri = {
    core: {
      invoke(command, args) {
        calls.push({ command, args: structuredClone(args) });
        switch (command) {
          case 'get_settings':
            return Promise.resolve({
              settings: structuredClone(state.settings),
              axTrusted: state.axTrusted,
              version: '7.1.0',
              captureAlive: true,
              capturePause: { kind: 'off' },
              unreadableSettings: false,
              pastePermissionNeeded: state.pastePermissionNeeded,
              voiceOver: state.voiceOver,
              rackShortcutsOff: structuredClone(state.rackShortcutsOff),
              unreadableRacks: state.unreadableRacks,
            });
          case 'update_settings': {
            const reason = refuse(args.settings);
            if (reason) return Promise.reject(reason);
            const { racks, ...rest } = structuredClone(args.settings);
            Object.assign(state.settings, rest);
            if (racks) Object.assign(state.settings.racks, racks);
            setTimeout(() => emit('raff://changed'));
            return Promise.resolve(null);
          }
          case 'get_racks':
            return Promise.resolve({
              enabled: state.settings.racks.enabled,
              racks: Array.from({ length: state.settings.racks.count }, (_, i) => ({
                n: i + 1,
                item: structuredClone(state.racks.get(i + 1) ?? null),
              })),
            });
          case 'clear_rack':
            state.racks.delete(args.n);
            setTimeout(() => emit('raff://changed'));
            return Promise.resolve(null);
          case 'check_hotkey':
            return Promise.resolve(check(args));
          case 'list_running_apps':
            return Promise.resolve([
              { name: 'Excel', bundleId: 'com.microsoft.Excel' },
              { name: 'Safari', bundleId: 'com.apple.Safari' },
            ]);
          // Fix 1: the file is read and shown before anything is applied.
          case 'inspect_backup':
            return Promise.resolve({
              chosen: true,
              token: 'file',
              pinned: 0,
              newPinned: 0,
              settings: nextImport.settings,
              racksInFile: nextImport.racksInFile ?? true,
            });
          case 'import_backup':
            return Promise.resolve(nextImport);
          case 'learning_summary':
            return Promise.resolve([]);
          case 'consume_update_intent':
            return Promise.resolve(false);
          default:
            return Promise.resolve(null);
        }
      },
    },
    event: {
      listen(event, handler) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
        return Promise.resolve(() => listeners.get(event)?.delete(handler));
      },
    },
  };
  return {
    tauri,
    state,
    calls,
    of: (command) => calls.filter((call) => call.command === command),
    answerChecks(fn) {
      check = fn;
    },
    refuseSaves(fn) {
      refuse = fn;
    },
    importNext(result) {
      nextImport = result;
    },
    emit,
  };
}

async function mount() {
  const dom = new JSDOM(settingsHtml, { url: 'http://localhost/settings.html' });
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.matchMedia = () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
  // Someone who last left the window on «التعلّم».
  dom.window.localStorage.setItem('raff.settings.active-tab', 'settings-tab-learning');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const fake = backend();
  dom.window.__TAURI__ = fake.tauri;
  const uncaught = [];
  dom.window.addEventListener('unhandledrejection', (event) => uncaught.push(String(event.reason)));
  await import('../src/js/settings.js?racks-tab');
  await flush();
  return { dom, fake, uncaught };
}

test('settings: the «الرفوف» tab', async (t) => {
  const { dom, fake, uncaught } = await mount();
  const doc = dom.window.document;
  const byId = (id) => doc.getElementById(id);
  const click = async (id) => {
    byId(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush();
  };
  const record = async (badgeId, init) => {
    byId(badgeId).click();
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    await flush();
  };
  const saves = () => fake.of('update_settings').map((call) => call.args.settings);
  const cards = () => [...byId('rack-list').querySelectorAll('.rack-card')];

  await t.test('«الرفوف» takes «التعلّم»’s place: still five tabs (ت١٠٨)', () => {
    // «التحويلات» is registered hidden for a later phase: not one of them.
    const tabs = [...doc.querySelectorAll('#settings-tabs [role="tab"]')].filter((tab) => !tab.hidden);
    assert.deepEqual(
      tabs.map((tab) => tab.textContent.trim()),
      ['عام', 'الالتقاط', 'الخصوصية', 'الرفوف', 'حول']
    );
    const tab = byId('settings-tab-racks');
    assert.equal(tab.getAttribute('aria-controls'), 'settings-panel-racks');
    assert.equal(byId('settings-panel-racks').getAttribute('aria-labelledby'), 'settings-tab-racks');
    assert.equal(byId('settings-tab-learning'), null);
    assert.equal(byId('settings-panel-learning'), null);
  });

  await t.test('a window left on «التعلّم» opens on «الالتقاط», where its rows went', () => {
    assert.equal(byId('settings-tab-capture').getAttribute('aria-selected'), 'true');
    assert.equal(byId('settings-panel-capture').hidden, false);
  });

  await t.test('the learning rows sit at the end of «الالتقاط», under «التعلّم», as they were', async () => {
    const capture = byId('settings-panel-capture');
    for (const id of ['learning-toggle', 'show-learning', 'learning-view', 'clear-learning']) {
      assert.ok(capture.contains(byId(id)), `${id} in «الالتقاط»`);
    }
    const group = byId('learning-toggle').closest('.settings-group');
    assert.equal(group.querySelector('.group-title')?.textContent.trim(), 'التعلّم');
    const groups = [...capture.querySelectorAll('.settings-group')];
    assert.equal(groups.at(-1), group, 'the last group of the page');
    assert.equal(byId('learning-toggle').getAttribute('aria-checked'), 'true');
    await click('learning-toggle');
    assert.deepEqual(saves().at(-1), { learningEnabled: false });
  });

  await t.test('the paste permission is said in «الالتقاط», as a warning with its step (ت٩٥)', () => {
    const box = byId('paste-permission');
    assert.ok(byId('settings-panel-capture').contains(box));
    assert.equal(box.hidden, false);
    assert.equal(box.dataset.tone, 'warning');
    assert.equal(
      byId('paste-permission-text').textContent.trim(),
      'لا يسمح macOS لرفّ بقراءة ما تنسخه، فلا يحفظ شيئًا. اختر «سماح» لرفّ في إعدادات النظام ← الخصوصية والأمن ← اللصق من تطبيقات أخرى، وإن عرض macOS «الإنهاء وإعادة الفتح» فاختره.'
    );
  });

  await t.test('a card per rack, from get_racks: its name, its keys, what is on it', async () => {
    await click('settings-tab-racks');
    assert.equal(byId('racks-toggle').getAttribute('aria-checked'), 'true');
    assert.equal(byId('racks-count').value, '3');
    assert.equal(cards().length, 3);
    assert.deepEqual(
      cards().map((card) => card.querySelector('.rack-title').textContent.trim()),
      ['الرفّ 1', 'الرفّ 2', 'الرفّ 3']
    );
    assert.equal(byId('rack-1-paste').textContent, '⌃⌥1');
    assert.equal(byId('rack-1-copy').textContent, '⌃⌥⇧1');
    assert.match(byId('rack-1-preview').textContent, /عنوان المكتب/u);
    assert.equal(byId('rack-1-clear').disabled, false);
    assert.equal(byId('rack-2-preview').textContent.trim(), 'فارغ');
    assert.equal(byId('rack-2-clear').disabled, true, 'nothing to empty');
    assert.ok(fake.of('get_racks').length > 0);
  });

  await t.test('Accessibility is said to be needed here, with the way to grant it', async () => {
    const row = byId('racks-permission');
    assert.equal(row.hidden, false);
    assert.match(row.textContent, /لازم/u);
    assert.equal(byId('racks-permission-action').hidden, false);
    await click('racks-permission-action');
    assert.equal(fake.of('request_accessibility').length, 1);
    assert.equal(fake.of('open_accessibility_settings').length, 1);
    // «الخصوصية» still calls it optional, for pasting alone (ت-٠).
    assert.match(byId('accessibility-label').textContent, /اختياري/u);
  });

  await t.test('a shortcut that did not register at launch is marked on its card', () => {
    assert.ok(byId('rack-2-copy').classList.contains('is-refused'));
    assert.equal(byId('rack-2-paste').classList.contains('is-refused'), false);
    const note = byId('rack-2-note');
    assert.equal(note.hidden, false);
    assert.match(note.textContent, /لم يُسجَّل/u);
    assert.match(note.textContent, /اختصار فتح رفّ/u, 'why, in general');
    assert.match(note.textContent, /غيّره|اختر غيره/u, 'and the step');
    assert.equal(byId('rack-1-note').hidden, true);
  });

  await t.test('the recorder: a key every app uses is refused before Rust is asked', async () => {
    const checks = fake.of('check_hotkey').length;
    const before = saves().length;
    await record('rack-1-paste', { code: 'KeyV', key: 'v', metaKey: true });
    assert.equal(fake.of('check_hotkey').length, checks);
    assert.equal(saves().length, before);
    assert.match(byId('rack-1-status').textContent, /كل التطبيقات تستعمل/u);
    assert.equal(byId('rack-1-paste').textContent, '⌃⌥1', 'the badge keeps its keys');
  });

  await t.test('the recorder: what check_hotkey refuses is said and not saved', async () => {
    fake.answerChecks(({ accel }) => [{ kind: 'duplicate', accel, with: { kind: 'paste', n: 2 } }]);
    const before = saves().length;
    await record('rack-1-paste', { code: 'Digit2', key: '2', ctrlKey: true, altKey: true });
    const asked = fake.of('check_hotkey').at(-1).args;
    assert.deepEqual(asked, { accel: 'ctrl+alt+2', target: { kind: 'paste', n: 1 } });
    assert.equal(saves().length, before, 'nothing saved');
    assert.match(byId('rack-1-status').textContent, /«الصق من الرفّ 2»/u);
    assert.ok(byId('rack-1-status').classList.contains('error'));

    fake.answerChecks(({ accel }) => [{ kind: 'duplicate', accel, with: { kind: 'panel' } }]);
    await record('rack-1-paste', { code: 'KeyV', key: 'V', shiftKey: true, metaKey: true });
    assert.match(byId('rack-1-status').textContent, /فتح رفّ/u);

    fake.answerChecks(({ accel }) => [{ kind: 'system', accel, status: -9878 }]);
    await record('rack-1-paste', { code: 'KeyK', key: 'k', ctrlKey: true, metaKey: true });
    assert.match(byId('rack-1-status').textContent, /macOS/u);
    assert.equal(saves().length, before);
  });

  await t.test('the recorder: a warning is said and the shortcut saved, all nine sent', async () => {
    fake.answerChecks(({ accel }) => [{ kind: 'knownApp', accel, app: 'bold' }]);
    await record('rack-1-paste', { code: 'KeyB', key: 'b', metaKey: true });
    const sent = saves().at(-1);
    assert.deepEqual(Object.keys(sent), ['racks']);
    assert.deepEqual(Object.keys(sent.racks), ['shortcuts']);
    assert.equal(sent.racks.shortcuts.length, 9);
    assert.deepEqual(sent.racks.shortcuts[0], { copy: 'ctrl+alt+shift+1', paste: 'super+b' });
    assert.deepEqual(sent.racks.shortcuts.slice(1), nine().slice(1), 'the others untouched');
    assert.match(byId('rack-1-status').textContent, /حُفظ/u);
    assert.match(byId('rack-1-status').textContent, /عريض/u);
    assert.ok(byId('rack-1-status').classList.contains('warning'));
    assert.equal(byId('rack-1-paste').textContent, '⌘B');
  });

  await t.test('the recorder: a clean shortcut is saved, and a refusal on save is said', async () => {
    fake.answerChecks(() => []);
    await record('rack-3-copy', { code: 'Digit3', key: '3', altKey: true, shiftKey: true, metaKey: true });
    assert.deepEqual(saves().at(-1).racks.shortcuts[2], { copy: 'alt+shift+super+3', paste: 'ctrl+alt+3' });
    assert.equal(byId('rack-3-status').textContent, '');

    fake.refuseSaves((patch) => (patch.racks?.shortcuts ? 'raff/hotkey-taken' : null));
    await record('rack-3-copy', { code: 'Digit4', key: '4', altKey: true, shiftKey: true, metaKey: true });
    assert.match(byId('rack-3-status').textContent, /مأخوذ/u);
    assert.equal(byId('rack-3-copy').textContent, '⌥⇧⌘3', 'what is saved stands');
    fake.refuseSaves(() => null);
  });

  await t.test('«أفرغ» empties its rack', async () => {
    await click('rack-1-clear');
    assert.deepEqual(fake.of('clear_rack').at(-1).args, { n: 1 });
    assert.equal(byId('rack-1-preview').textContent.trim(), 'فارغ');
    assert.equal(byId('rack-1-clear').disabled, true);
  });

  await t.test('VoiceOver on: the warning, and «استعمل ⌥⌘» for the racks in use (ت٩٤، ت٩٩)', async () => {
    const box = byId('voiceover-warning');
    assert.equal(box.hidden, false, 'rack 2 still uses ⌃⌥');
    assert.match(box.textContent, /VoiceOver/u);
    assert.match(box.textContent, /شريط القوائم/u, 'and the menu as the other way');

    fake.refuseSaves((patch) => (patch.racks?.shortcuts ? 'raff/hotkey-taken' : null));
    await click('voiceover-apply');
    assert.match(byId('voiceover-status').textContent, /مأخوذ|تعذّر/u, 'a refusal is said');
    assert.equal(box.hidden, false);
    fake.refuseSaves(() => null);

    await click('voiceover-apply');
    const sent = saves().at(-1).racks.shortcuts;
    assert.deepEqual(sent.slice(0, 3), [1, 2, 3].map((n) => ({ paste: `alt+super+${n}`, copy: `alt+shift+super+${n}` })));
    assert.deepEqual(sent.slice(3), nine().slice(3), 'racks not in use keep theirs');
    assert.equal(byId('rack-2-paste').textContent, '⌥⌘2');
    // ت١٤٣(١): the chord and the switcher are still on ⌃⌥ while they are on.
    assert.equal(box.hidden, false, 'the chord is still on ⌃⌥');
    assert.equal(byId('voiceover-keys-text').hidden, true, 'no rack in use is on ⌃⌥ now');
    assert.equal(byId('voiceover-apply').hidden, true);
    assert.equal(byId('voiceover-chord-text').hidden, false);
    assert.match(byId('voiceover-chord-text').textContent, /«الوتر والمبدّل»/u);
    await click('chord-toggle');
    assert.deepEqual(saves().at(-1), { racks: { chord: false } });
    assert.equal(box.hidden, true, 'nothing of the racks is on ⌃⌥ now');
    await click('chord-toggle');
    assert.equal(box.hidden, false);
  });

  // Review of RA-002: racks settings that did not read leave the racks on
  // disk untouched and keep nothing new, until they are set here and رفّ
  // starts again. The tab says so.
  await t.test('racks settings that did not read are said, with what to do', async () => {
    const box = byId('racks-unreadable');
    assert.equal(box.hidden, true, 'nothing to say while they read');
    fake.state.unreadableRacks = true;
    fake.emit('raff://changed');
    await flush();
    assert.equal(box.hidden, false);
    assert.equal(box.getAttribute('role'), 'status');
    assert.equal(box.dataset.tone, 'warning');
    assert.match(box.textContent, /تعذّرت قراءة إعدادات الرفوف/u);
    assert.match(box.textContent, /لم يُمسّ/u, 'what was on them is kept');
    assert.match(box.textContent, /أعد تشغيل/u, 'and the way back');
    fake.state.unreadableRacks = false;
    fake.emit('raff://changed');
    await flush();
    assert.equal(box.hidden, true);
  });

  await t.test('«أعد حافظة النظام كما كانت» is on, and says what it does', async () => {
    const box = byId('restore-toggle');
    assert.equal(box.getAttribute('aria-checked'), 'true');
    assert.match(byId('restore-sub').textContent, /تعود حافظتك كما كانت/u);
    await click('restore-toggle');
    assert.deepEqual(saves().at(-1), { racks: { restoreClipboard: false } });
    assert.equal(box.getAttribute('aria-checked'), 'false');
  });

  await t.test('«بلا استعادة»: apps are added from those running or by id, and removed', async () => {
    assert.equal(byId('no-restore-list').children.length, 0, 'empty to begin with');
    await click('manage-no-restore');
    assert.equal(byId('manage-no-restore').getAttribute('aria-expanded'), 'true');
    assert.equal(byId('no-restore-manager').hidden, false);
    byId('no-restore-running').value = 'com.microsoft.Excel';
    await click('add-no-restore');
    assert.deepEqual(saves().at(-1), { racks: { noRestoreApps: ['com.microsoft.Excel'] } });
    assert.deepEqual(
      [...byId('no-restore-list').querySelectorAll('.bundle')].map((node) => node.textContent),
      ['com.microsoft.Excel']
    );
    assert.ok(
      ![...byId('no-restore-running').options].some((option) => option.value === 'com.microsoft.Excel'),
      'an app on the list is not offered again'
    );

    byId('no-restore-bundle').value = 'com.vmware.fusion';
    await click('add-no-restore-manual');
    assert.deepEqual(saves().at(-1), { racks: { noRestoreApps: ['com.microsoft.Excel', 'com.vmware.fusion'] } });

    byId('no-restore-bundle').value = 'com.vmware.fusion';
    await click('add-no-restore-manual');
    assert.equal(byId('no-restore-manual-error').hidden, false, 'one already listed is said to be');
    byId('no-restore-bundle').value = '';

    const remove = [...byId('no-restore-list').querySelectorAll('.remove-excluded')][0];
    remove.click();
    await flush();
    assert.deepEqual(saves().at(-1), { racks: { noRestoreApps: ['com.vmware.fusion'] } });
    assert.deepEqual(fake.state.settings.excludedApps, [], 'the excluded apps are another list');
  });

  await t.test('the count is chosen from one to nine, and the cards follow it', async () => {
    const select = byId('racks-count');
    assert.equal(select.options.length, 9);
    assert.equal(select.options[0].textContent, 'رفّ واحد');
    assert.equal(select.options[4].textContent, '5 رفوف');
    select.value = '5';
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await flush();
    assert.deepEqual(saves().at(-1), { racks: { count: 5 } });
    assert.equal(cards().length, 5);
    assert.equal(cards()[4].querySelector('.rack-title').textContent.trim(), 'الرفّ 5');
  });

  await t.test('«الرفوف» off: the cards go, the switch and the count stay', async () => {
    await click('racks-toggle');
    assert.deepEqual(saves().at(-1), { racks: { enabled: false } });
    assert.equal(byId('racks-toggle').getAttribute('aria-checked'), 'false');
    assert.equal(byId('racks-cards').hidden, true);
    assert.equal(byId('racks-toggle').closest('[hidden]'), null);
    assert.equal(byId('racks-count').closest('[hidden]'), null);
    await click('racks-toggle');
    assert.equal(byId('racks-cards').hidden, false);
  });

  await t.test('the panel’s shortcut: ⌘Space is refused, in words true of Spotlight (ت١١٧)', async () => {
    await click('settings-tab-general');
    const before = saves().length;
    await record('hotkey-chip', { code: 'Space', key: ' ', metaKey: true });
    assert.equal(saves().length, before);
    assert.match(byId('hotkey-sub').textContent, /Spotlight/u);
  });

  await t.test('a backup’s rack shortcuts are applied a rack at a time; a refused one alone stays (ت١١٨)', async () => {
    await click('settings-tab-capture');
    const here = structuredClone(fake.state.settings);
    const shortcuts = structuredClone(here.racks.shortcuts);
    shortcuts[0] = { copy: 'ctrl+shift+super+1', paste: 'ctrl+super+1' };
    shortcuts[1] = { copy: 'ctrl+shift+super+2', paste: 'ctrl+super+2' };
    shortcuts[3] = { copy: 'ctrl+shift+super+4', paste: 'ctrl+super+4' };
    fake.importNext({
      imported: true,
      added: 0,
      skipped: 0,
      settings: { ...here, racks: { ...here.racks, restoreClipboard: true, shortcuts } },
    });
    fake.refuseSaves((patch) =>
      patch.racks?.shortcuts?.[1]?.paste === 'ctrl+super+2' ? 'raff/hotkey-taken' : null
    );
    const before = saves().length;
    await click('import-backup');
    // The racks' settings are never chosen for the user.
    assert.equal(byId('import-racks').getAttribute('aria-checked'), 'false');
    await click('import-racks');
    await click('import-accept');
    fake.refuseSaves(() => null);
    const sent = saves().slice(before);
    assert.deepEqual(sent[0], { racks: { restoreClipboard: true } }, 'the preferences first');
    const rackSaves = sent.slice(1);
    assert.equal(rackSaves.length, 3, 'one save for each rack that changed');
    // Each is the list as it stands, with one rack changed.
    assert.deepEqual(rackSaves[0].racks.shortcuts[0], shortcuts[0]);
    assert.deepEqual(rackSaves[0].racks.shortcuts.slice(1), here.racks.shortcuts.slice(1));
    assert.deepEqual(rackSaves[1].racks.shortcuts[1], shortcuts[1]);
    assert.deepEqual(rackSaves[1].racks.shortcuts[3], here.racks.shortcuts[3]);
    assert.deepEqual(rackSaves[2].racks.shortcuts[3], shortcuts[3]);
    assert.deepEqual(rackSaves[2].racks.shortcuts[1], here.racks.shortcuts[1], 'the refused rack is left as it was');
    const now = fake.state.settings.racks.shortcuts;
    assert.deepEqual(now[0], shortcuts[0]);
    assert.deepEqual(now[1], here.racks.shortcuts[1]);
    assert.deepEqual(now[3], shortcuts[3]);
    assert.match(byId('backup-status').textContent, /الرفّ 2/u, 'the refused one is named');
    assert.doesNotMatch(byId('backup-status').textContent, /الرفّ 1|الرفّ 4/u);
  });

  // ت١٤٣(٤): a file with fewer racks empties those past its count, and the
  // import's line says so.
  await t.test('a backup with fewer racks says which it emptied', async () => {
    const here = structuredClone(fake.state.settings);
    assert.equal(here.racks.count, 5, 'five racks by now, from the count test above');
    fake.importNext({
      imported: true,
      added: 0,
      skipped: 0,
      settings: { ...here, racks: { ...here.racks, count: 2 } },
      racksInFile: true,
    });
    const before = saves().length;
    await click('import-backup');
    await click('import-racks');
    await click('import-accept');
    // Fix 1: a separate confirmation names the racks it would empty.
    assert.equal(byId('import-racks-overlay').hidden, false);
    assert.equal(
      byId('import-racks-text').textContent,
      'سيقل عدد الرفوف من 5 إلى 2. تطبيق هذا التغيير يفرغ الرفوف 3 و4 و5.'
    );
    assert.equal(saves().length, before, 'nothing saved before it is confirmed');
    await click('import-racks-empty');
    assert.deepEqual(saves().at(-1), { racks: { count: 2 } });
    assert.match(
      byId('backup-status').textContent,
      /وطُبّقت إعدادات رفوفه\. وعدد الرفوف في الملف 2، فأُفرغت الرفوف من 3 إلى 5\./u
    );
  });

  assert.deepEqual(uncaught, []);
});

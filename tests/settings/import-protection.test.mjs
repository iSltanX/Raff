// Fix 1: importing a backup writes nothing before the user has seen what the
// file would change and chosen. Three files from the plan, on a Mac with five
// racks (one of them locked):
//   - one that says two racks: cancelling changes nothing; «المثبّتات وحدها»
//     adds the new items and the five racks stay, contents and all, after a
//     restart;
//   - one that turns the racks off: nothing is emptied without its own
//     confirmation, and the locked rack's content is never shown;
//   - one from before the racks: they are not offered, and stay.
// A made-up Rust stands behind the page: the shelf, the settings, and what is
// on each rack, kept across a simulated restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { backupImpact, racksEmptied } from '../../src/js/logic.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const settingsHtml = readFileSync(path.join(here, '../../src/settings.html'), 'utf8');

const keys = (n) => ({ copy: `ctrl+alt+shift+${n}`, paste: `ctrl+alt+${n}` });
const nine = () => Array.from({ length: 9 }, (_, i) => keys(i + 1));
const SECRET = 'كلمة-سر-مقفلة-1234';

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
  retentionDays: 0,
  racks: {
    enabled: true,
    count: 5,
    shortcuts: nine(),
    restoreClipboard: true,
    noRestoreApps: [],
    kinds: ['normal', 'normal', 'normal', 'locked', 'normal'],
  },
};

/** This Mac, as Rust keeps it: survives a restart (a new window). */
function mac() {
  return {
    settings: structuredClone(SETTINGS),
    pinned: ['أول مثبّت', 'ثانٍ'],
    racks: new Map([
      [1, { text: 'على الرفّ الأول', placedAt: Date.now(), sourceApp: 'Notes' }],
      [3, { text: 'على الرفّ الثالث', placedAt: Date.now(), sourceApp: 'Notes' }],
      [4, { text: SECRET, placedAt: Date.now(), sourceApp: 'Notes' }],
      [5, { text: 'على الرفّ الخامس', placedAt: Date.now(), sourceApp: 'Notes' }],
    ]),
    /** The file `inspect_backup` reads next: its settings and pinned items. */
    file: null,
    held: null,
  };
}

/** A file: this Mac's settings with `change` laid over its racks. */
function fileWith(state, { racks, pinned = ['أول مثبّت', 'جديد ١', 'جديد ٢'], racksInFile = true, ...rest } = {}) {
  const settings = structuredClone(state.settings);
  if (racks) settings.racks = { ...settings.racks, ...racks };
  return { settings: { ...settings, ...rest }, pinned, racksInFile };
}

const flush = async (times = 16) => {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

let mounts = 0;

async function mount(state) {
  const calls = [];
  const dom = new JSDOM(settingsHtml, { url: 'http://localhost/settings.html' });
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.localStorage.setItem('raff.settings.active-tab', 'settings-tab-capture');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  dom.window.__TAURI__ = {
    core: {
      invoke(command, args) {
        calls.push({ command, args: structuredClone(args) });
        switch (command) {
          case 'get_settings':
            return Promise.resolve({ settings: structuredClone(state.settings), axTrusted: true, version: '9.0.0' });
          case 'update_settings': {
            const patch = structuredClone(args.settings);
            const next = { ...state.settings, ...patch };
            if (patch.racks) next.racks = { ...state.settings.racks, ...patch.racks };
            // As racks.rs: fewer racks, or racks off, empty what goes.
            const count = next.racks.enabled === false ? 0 : next.racks.count;
            for (const n of [...state.racks.keys()]) if (n > count) state.racks.delete(n);
            state.settings = next;
            return Promise.resolve(null);
          }
          case 'get_racks':
            return Promise.resolve({
              lockedAvailable: true,
              racks: Array.from({ length: state.settings.racks.count }, (_, i) => ({
                n: i + 1,
                item: state.racks.get(i + 1) ?? null,
                sealState: 'ok',
              })),
            });
          case 'inspect_backup': {
            const { settings, pinned, racksInFile } = state.file;
            state.held = { token: `t${calls.length}`, file: state.file };
            state.issued = [...(state.issued ?? []), state.held.token];
            return Promise.resolve({
              chosen: true,
              token: state.held.token,
              pinned: pinned.length,
              newPinned: pinned.filter((text) => !state.pinned.includes(text)).length,
              settings: structuredClone(settings),
              racksInFile,
            });
          }
          case 'import_backup': {
            if (state.held?.token !== args.token) return Promise.reject('raff/backup-stale');
            const { file } = state.held;
            state.held = null;
            if (args.pinned === false) return Promise.resolve({ imported: true, added: 0, skipped: 0, settings: file.settings });
            const fresh = file.pinned.filter((text) => !state.pinned.includes(text));
            state.pinned.push(...fresh);
            return Promise.resolve({
              imported: true,
              added: fresh.length,
              skipped: file.pinned.length - fresh.length,
              settings: file.settings,
              racksInFile: file.racksInFile,
            });
          }
          case 'list_running_apps':
          case 'learning_summary':
            return Promise.resolve([]);
          default:
            return Promise.resolve(null);
        }
      },
    },
    event: { listen: () => Promise.resolve(() => {}) },
  };
  mounts += 1;
  await import(`../../src/js/settings.js?import-protection-${mounts}`);
  await flush();
  const doc = dom.window.document;
  const byId = (id) => doc.getElementById(id);
  const click = async (id) => {
    byId(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush();
  };
  const of = (command) => calls.filter((call) => call.command === command);
  return { dom, doc, byId, click, of };
}

const contents = (state) => Object.fromEntries([...state.racks].map(([n, item]) => [n, item.text]));

test('the impact, sorted: pinned items, preferences, racks — and what racks would empty', () => {
  const current = structuredClone(SETTINGS);
  const fewer = backupImpact(current, { pinned: 3, newPinned: 2, settings: { ...current, racks: { ...current.racks, count: 2 } } });
  assert.deepEqual(fewer.pinned, { total: 3, added: 2, any: true });
  assert.equal(fewer.preferences.any, false);
  assert.deepEqual(fewer.racks.emptied, [3, 4, 5]);
  assert.equal(fewer.racks.countFrom, 5);
  assert.equal(fewer.racks.countTo, 2);

  const off = backupImpact(current, { settings: { ...current, racks: { ...current.racks, enabled: false } } });
  assert.equal(off.racks.turnsOff, true);
  assert.deepEqual(off.racks.emptied, [1, 2, 3, 4, 5], 'every rack, the locked one too');

  const old = backupImpact(current, { racksInFile: false, settings: { ...current, appearance: 'dark', racks: { count: 3 } } });
  assert.equal(old.racks.inFile, false);
  assert.equal(old.racks.any, false, 'the defaults standing in for an old file are not its racks');
  assert.deepEqual(old.preferences.fields, ['appearance']);

  assert.deepEqual(racksEmptied({ enabled: false, count: 5 }, { count: 1 }), [], 'racks already off empty nothing');
  assert.deepEqual(racksEmptied({ enabled: true, count: 3 }, { count: 4 }), []);
});

test('a file with two racks, cancelled: the shelf, the settings and the racks stay as they were', async () => {
  const state = mac();
  const before = { settings: structuredClone(state.settings), pinned: [...state.pinned], racks: contents(state) };
  state.file = fileWith(state, { racks: { count: 2 }, appearance: 'dark' });
  const { byId, click, of } = await mount(state);

  await click('import-backup');
  assert.equal(byId('import-overlay').hidden, false, 'the file is shown before anything is applied');
  assert.equal(of('import_backup').length, 0);
  assert.equal(of('update_settings').length, 0);
  // Three groups; the racks' settings are not chosen for the user.
  assert.equal(byId('import-pinned').getAttribute('aria-checked'), 'true');
  assert.equal(byId('import-preferences').getAttribute('aria-checked'), 'true');
  assert.equal(byId('import-racks').getAttribute('aria-checked'), 'false');
  assert.match(byId('import-racks-sub').textContent, /عددها من 5 إلى 2/u);
  assert.match(byId('import-racks-sub').textContent, /يفرغ الرفوف 3 و4 و5/u);
  assert.match(byId('import-pinned-sub').textContent, /عنصران/u);

  await click('import-cancel');
  assert.equal(byId('import-overlay').hidden, true);
  assert.match(byId('backup-status').textContent, /لم يُستورد شيء/u);

  // Cancelled at the second step too.
  await click('import-backup');
  await click('import-racks');
  await click('import-accept');
  assert.equal(byId('import-racks-overlay').hidden, false);
  assert.equal(
    byId('import-racks-text').textContent,
    'سيقل عدد الرفوف من 5 إلى 2. تطبيق هذا التغيير يفرغ الرفوف 3 و4 و5. والمقفل منها يُفرغ ولا يُعرض شيء مما عليه. يمكنك استيراد ما اخترته دون إعدادات الرفوف والاحتفاظ برفوفك الحالية.'
  );
  await click('import-racks-cancel');

  assert.equal(of('import_backup').length, 0, 'no pinned item added');
  assert.equal(of('update_settings').length, 0, 'no setting saved');
  assert.deepEqual(state.settings, before.settings);
  assert.deepEqual(state.pinned, before.pinned);
  assert.deepEqual(contents(state), before.racks);
});

test('«المثبّتات وحدها»: the new items are added, and the five racks stay after a restart', async () => {
  const state = mac();
  const racksBefore = contents(state);
  state.file = fileWith(state, { racks: { count: 2 }, appearance: 'dark' });
  const first = await mount(state);

  await first.click('import-backup');
  await first.click('import-preferences'); // the pinned items alone
  assert.equal(first.byId('import-preferences').getAttribute('aria-checked'), 'false');
  await first.click('import-accept');
  assert.equal(first.byId('import-racks-overlay').hidden, true, 'nothing to empty: no second question');
  assert.deepEqual(first.of('import_backup').at(-1).args, { token: state.issued.at(-1), pinned: true }, 'the file inspected, by its token');
  assert.equal(first.of('update_settings').length, 0);
  assert.deepEqual(state.pinned, ['أول مثبّت', 'ثانٍ', 'جديد ١', 'جديد ٢']);
  assert.match(first.byId('backup-status').textContent, /أُضيف عنصران، وتُخطّي ما كان موجودًا من قبل \(1\)\./u);
  assert.match(first.byId('backup-status').textContent, /وبقيت تفضيلاتك كما هي\. وبقيت رفوفك كما هي\./u);

  // Raff starts again: a new window over the same Mac.
  const second = await mount(state);
  await second.click('settings-tab-racks');
  assert.equal(second.byId('racks-count').value, '5');
  assert.equal(second.byId('rack-list').children.length, 5);
  assert.deepEqual(contents(state), racksBefore);
  assert.match(second.byId('rack-5-preview').textContent, /على الرفّ الخامس/u);
  assert.equal(state.settings.appearance, 'light', 'the preferences were not chosen');
});

test('choosing the racks, then «احتفظ برفوفي»: the rest is imported, the racks are not', async () => {
  const state = mac();
  state.file = fileWith(state, { racks: { count: 2 } });
  const { byId, click, of } = await mount(state);
  await click('import-backup');
  await click('import-racks');
  await click('import-accept');
  assert.equal(byId('import-racks-keep').hidden, false);
  assert.equal(byId('import-racks-keep'), byId('import-racks-keep').ownerDocument.activeElement, 'the safe answer has the keyboard');
  await click('import-racks-keep');
  assert.equal(of('import_backup').length, 1);
  assert.equal(of('update_settings').length, 0);
  assert.equal(state.settings.racks.count, 5);
  assert.equal(state.racks.size, 4);
});

test('a file that turns the racks off empties nothing without its own confirmation; the locked one stays unseen', async () => {
  const state = mac();
  state.file = fileWith(state, { racks: { enabled: false }, pinned: ['أول مثبّت'] });
  const { doc, byId, click, of } = await mount(state);

  await click('import-backup');
  assert.equal(byId('import-pinned').disabled, true, 'nothing new on the shelf');
  assert.equal(byId('import-preferences').disabled, true);
  assert.equal(byId('import-accept').disabled, true, 'nothing chosen yet');
  assert.match(byId('import-racks-sub').textContent, /يعطّل الرفوف\./u);
  await click('import-accept');
  assert.equal(byId('import-overlay').hidden, false, '«استيراد» waits for a choice');

  await click('import-racks');
  await click('import-accept');
  const text = byId('import-racks-text').textContent;
  assert.match(text, /^الرفوف معطّلة في الملف، فتُعطَّل هنا\. تطبيق هذا التغيير يفرغ الرفوف 1 و2 و3 و4 و5\./u);
  assert.match(text, /والمقفل منها يُفرغ ولا يُعرض شيء مما عليه/u);
  assert.equal(byId('import-racks-keep').hidden, true, 'nothing else was chosen');
  assert.ok(!doc.body.textContent.includes(SECRET), 'the locked rack’s content is never on the page');
  assert.equal(of('update_settings').length, 0, 'nothing applied while it asks');

  await click('import-racks-cancel');
  assert.equal(state.settings.racks.enabled, true);
  assert.equal(state.racks.size, 4, 'nothing emptied');

  // Asked again, and confirmed: only then.
  await click('import-backup');
  await click('import-racks');
  await click('import-accept');
  await click('import-racks-empty');
  assert.deepEqual(of('update_settings').at(-1).args.settings, { racks: { enabled: false } });
  assert.equal(state.racks.size, 0);
  assert.match(byId('backup-status').textContent, /والرفوف معطّلة في الملف، فعُطّلت هنا وأُفرغت كلها\./u);
  assert.ok(!doc.body.textContent.includes(SECRET));
});

test('a file from before the racks: they are not offered, and stay', async () => {
  const state = mac();
  // What Rust hands back for an old file is the defaults (three racks).
  state.file = fileWith(state, { racks: { count: 3 }, appearance: 'dark', racksInFile: false });
  const { byId, click, of } = await mount(state);

  await click('import-backup');
  assert.equal(byId('import-racks').disabled, true);
  assert.equal(byId('import-racks').getAttribute('aria-checked'), 'false');
  assert.equal(
    byId('import-racks-sub').textContent,
    'الملف من إصدار أقدم بلا إعدادات للرفوف، فتبقى رفوفك كما هي.'
  );
  await click('import-accept');
  assert.equal(byId('import-racks-overlay').hidden, true);
  assert.deepEqual(of('update_settings').map((call) => call.args.settings), [{ appearance: 'dark' }]);
  assert.equal(state.settings.racks.count, 5);
  assert.equal(state.racks.size, 4);
  assert.match(byId('backup-status').textContent, /والملف من إصدار أقدم بلا إعدادات للرفوف، فبقيت رفوفك كما هي\./u);
});

test('the dialog keeps the keyboard: Escape cancels, Tab stays inside', async () => {
  const state = mac();
  state.file = fileWith(state, { racks: { count: 2 } });
  const { dom, doc, byId, click, of } = await mount(state);
  byId('import-backup').focus();
  await click('import-backup');
  assert.equal(doc.activeElement, byId('import-pinned'), 'the first choice has the keyboard');
  assert.equal(byId('settings-window').hasAttribute('inert'), true);
  const press = (key, init = {}) =>
    doc.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  for (let i = 0; i < 8; i += 1) {
    press('Tab');
    assert.ok(byId('import-overlay').contains(doc.activeElement), 'Tab never leaves the dialog');
  }
  press('Escape');
  await flush();
  assert.equal(byId('import-overlay').hidden, true);
  assert.equal(byId('settings-window').hasAttribute('inert'), false);
  assert.equal(doc.activeElement, byId('import-backup'), 'the keyboard goes back to «استيراد…»');
  assert.equal(of('import_backup').length, 0);
});

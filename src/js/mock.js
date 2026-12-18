// Design-review mock. Used only when the pages are opened outside Tauri
// (window.__TAURI__ absent), so every screen can be compared side by side with
// the approved Figma frames in a plain browser.
//
// The sample content is neutral, realistic Arabic and Latin clipboard content,
// so README screenshots never carry anyone's real clipboard.
//
// It answers the way Rust answers, `raff://changed` included: a page under
// review in a state the app never reaches is reviewing the wrong page.

import { highlightRanges, normalizeArabic } from './logic.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const now = Date.now();

const item = (id, type, text, sourceApp, bundleId, agoMs, isPinned = false) => ({
  id,
  type,
  text,
  sourceApp,
  sourceAppBundleId: bundleId,
  createdAt: now - agoMs,
  isPinned,
  copyCount: 3,
  pasteCount: 1,
  lastUsedAt: now - agoMs,
  hasImage: type === 'image',
});

const PINNED = [
  item('p1', 'text', 'عنوان المكتب: طريق الملك فهد، حي العليا، الرياض', 'الملاحظات', 'com.apple.Notes', 50 * HOUR, true),
];

const RECENT = [
  item('r1', 'text', 'الاجتماع يوم الأحد الساعة ١٠ صباحًا في قاعة الإبداع', 'التقويم', 'com.apple.iCal', 1 * MIN),
  item('r2', 'link', 'https://developer.apple.com/design/human-interface-guidelines', 'Safari', 'com.apple.Safari', 12 * MIN),
  // A picture's text is what Rust writes for it (`monitor.rs`): its size.
  item('r3', 'image', 'صورة 1440×900', 'لقطة الشاشة', 'com.apple.screenshot', 40 * MIN),
  item('r4', 'code', 'const items = NSPasteboard.general.pasteboardItems', 'Xcode', 'com.apple.dt.Xcode', 2 * HOUR),
  item('r5', 'text', 'شكرًا لكم، تم استلام الطلب وسيتم الشحن خلال يومين.', 'البريد', 'com.apple.mail', 5 * HOUR),
  item('r6', 'text', 'Meeting notes — roadmap review: search speed and Arabic onboarding', 'الملاحظات', 'com.apple.Notes', 26 * HOUR),
  item('r7', 'link', 'https://github.com/iSltanX/Raff/releases/latest', 'Safari', 'com.apple.Safari', 30 * HOUR),
];

// Design review: `?pause=timed` (or skipNext / untilRestart) shows the
// capture strip; `?capture=off` shows capture turned off;
// `?settings=unreadable` shows a settings.json that did not parse.
const params = new URLSearchParams(globalThis.location?.search ?? '');
let MOCK_PAUSE = params.get('pause') ?? 'off';
// One saved custom transform (3.5), «للنشر», written as escapes.
let MOCK_TRANSFORMS = [
  {
    id: 'publish',
    name: '\u0644\u0644\u0646\u0634\u0631',
    shortcut: 1,
    steps: [{ step: 'tashkeel', enabled: true }, { step: 'tatweel', enabled: true }, { step: 'collapse-spaces', enabled: true }],
  },
];
let MOCK_UNREADABLE_SETTINGS = params.get('settings') === 'unreadable';
// Design review (review of RA-002): `?racks-settings=unreadable` says the
// racks' own settings did not read, as Rust does in `unreadableRacks`.
const MOCK_UNREADABLE_RACKS = params.get('racks-settings') === 'unreadable';

let pendingDelete = null;
let deleteSequence = 0;
// The only way into the update window is `request_check_from_menu`, which
// leaves one check for the window to claim before opening it (`updater.rs`):
// a freshly loaded update page always finds one.
let updateIntent = true;
// Set once the mock has "checked": `open_updates` then hands the window what
// was found, as Rust does.
let updateFound = false;

const listeners = new Map();

export function mockListen(event, handler) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(handler);
  return Promise.resolve(() => listeners.get(event)?.delete(handler));
}

function announce(event = 'raff://changed', payload = null) {
  for (const handler of [...(listeners.get(event) ?? [])]) handler({ event, payload });
}

// What Rust follows with `raff://changed` once it succeeds; a paste or copy
// announces only the use it counted (`count_use`).
const CHANGES = new Set([
  'import_backup',
  'set_label',
  'toggle_pin',
  'delete_item',
  'undo_delete',
  'reorder_pinned',
  'update_settings',
  'clear_history',
  'clear_learning',
  'resume_capture',
  'put_on_rack',
  'clear_rack',
  'seal_onto_rack',
  'set_locked_confirm',
  'answer_capture_consent',
  'edit_queue',
  'add_to_queue',
  'forget_from_app',
  'exclude_app',
  'undo_exclude_app',
]);

// «التجميع أثناء النسخ» (4.1): the pieces of a collection under way, or null.
// The preview has no clipboard: `?collect=demo` starts one with three pieces.
let MOCK_COLLECTION = null;
// The panel's own last exclusion, while its Undo may take it back.
let MOCK_LAST_EXCLUDED = null;

// «الرفوف» (م-ر١), as previews only (`racks.rs`): rack n → its items, first
// first. A queue holds up to MOCK_MAX_QUEUE; the others one.
const MOCK_RACKS = new Map();
const MOCK_MAX_QUEUE = 20;
// Temporary racks: rack n → the time (ms) it empties.
const MOCK_EXPIRES = new Map();

// Design review (phase 12): `?racks=demo` starts with two racks filled, as the
// engine (phase 11) leaves them after ⌃⌥⇧1 and ⌃⌥⇧2 in other apps; `?ax=off`
// shows the panel without Accessibility.
if (params.get('racks') === 'demo') {
  MOCK_RACKS.set(1, [{
    type: 'text',
    text: 'رقم الحوالة: SA03 8000 0000 6080 1016 7519',
    sourceApp: 'الملاحظات',
    placedAt: now - 3 * MIN,
    hasImage: false,
  }]);
  MOCK_RACKS.set(2, [{
    type: 'link',
    text: 'https://github.com/iSltanX/Raff/blob/main/PRIVACY.md',
    sourceApp: 'Safari',
    placedAt: now - 8 * MIN,
    hasImage: false,
  }]);
}
const MOCK_AX_TRUSTED = params.get('ax') !== 'off';
let MOCK_TEMPLATES = [];
let mockUsageOn = params.get('used') === 'demo';
const MOCK_DISMISSED = new Set();
// `?paste=needed`: macOS asks before every read of the clipboard (phase 4).
const MOCK_PASTE_PERMISSION_NEEDED = params.get('paste') === 'needed';

/** `RackStore::keep` (ت١١٦): a rack no window shows does not stay. */
function keepRacks() {
  const count = SETTINGS.racks.enabled ? SETTINGS.racks.count : 0;
  for (const n of [...MOCK_RACKS.keys()]) {
    if (n > count) {
      MOCK_RACKS.delete(n);
      MOCK_EXPIRES.delete(n);
    }
  }
}

/** `RackSettings::kind_for`: rack n's kind, normal where none is stored. */
function rackKind(n) {
  return SETTINGS.racks.kinds[n - 1] ?? 'normal';
}

/** `RackStore::configure` (المرحلة ١٣): what a change of kind does to what is on the rack. */
function reconfigureRacks(before) {
  for (let n = 1; n <= 9; n += 1) {
    const was = before[n - 1] ?? 'normal';
    const kind = rackKind(n);
    if (was === kind) continue;
    const items = MOCK_RACKS.get(n) ?? [];
    MOCK_LAST_OUT.delete(n);
    MOCK_CURSOR.delete(n);
    if (was === 'temporary' || was === 'temporaryQueue' || was === 'locked') {
      // A temporary rack never reaches the disk; a locked one would take its
      // owner to open: both are emptied (المرحلة ١٣ب).
      MOCK_RACKS.delete(n);
      MOCK_EXPIRES.delete(n);
    } else if (kind === 'locked') {
      // Sealed as it stands, a queue's first alone: «••••» from here on.
      if (items.length) MOCK_RACKS.set(n, [lockedItem(items[0].placedAt)]);
    } else if (was === 'queue' && kind === 'normal') MOCK_RACKS.set(n, items.slice(0, 1));
    else if ((kind === 'temporary' || kind === 'temporaryQueue') && items.length) {
      if (kind === 'temporary') MOCK_RACKS.set(n, items.slice(0, 1));
      MOCK_EXPIRES.set(n, Date.now() + SETTINGS.racks.temporaryMinutes * 60_000);
    }
  }
}

// 3.2: a queue's values managed, its last out kept once, a repeating
// queue's place (`rack_queue.rs`).
const MOCK_LAST_OUT = new Map();
const MOCK_CURSOR = new Map();
let mockQueueIds = 0;
const isQueueKind = (kind) => kind === 'queue' || kind === 'temporaryQueue';
const rackLooping = (n) => rackKind(n) === 'queue' && SETTINGS.racks.loops?.[n - 1] === true;
const rackLabelPart = (list, n) => (typeof list?.[n - 1] === 'string' && list[n - 1].trim()) || null;

function queueItems(n) {
  const items = MOCK_RACKS.get(n) ?? [];
  for (const item of items) item.id ??= `q${(mockQueueIds += 1)}`;
  return items;
}

function queueView(n) {
  const items = queueItems(n);
  const looping = rackLooping(n);
  const cursor = looping && items.length ? Math.min(MOCK_CURSOR.get(n) ?? 0, items.length - 1) : 0;
  return structuredClone({
    n,
    kind: rackKind(n),
    name: rackLabelPart(SETTINGS.racks.names, n),
    symbol: rackLabelPart(SETTINGS.racks.symbols, n),
    looping,
    position: looping && items.length ? cursor + 1 : null,
    items: items.map(({ id, type, text, hasImage }) => ({ id, type, text, hasImage })),
    room: MOCK_MAX_QUEUE - items.length,
    max: MOCK_MAX_QUEUE,
    canRestore: MOCK_LAST_OUT.has(n),
    expiresAt: items.length ? (MOCK_EXPIRES.get(n) ?? null) : null,
  });
}

function editQueue(n, edit) {
  const items = queueItems(n);
  const at = (id) => items.findIndex((item) => item.id === id);
  switch (edit?.op) {
    case 'move': {
      const from = at(edit.id);
      if (from < 0) return 'raff/no-such-item';
      const [item] = items.splice(from, 1);
      items.splice(Math.min(edit.to, items.length), 0, item);
      return null;
    }
    case 'remove': {
      const from = at(edit.id);
      if (from < 0) return 'raff/no-such-item';
      items.splice(from, 1);
      return null;
    }
    case 'reverse':
      items.reverse();
      return null;
    case 'firstToEnd':
      if (items.length > 1) items.push(items.shift());
      return null;
    case 'restoreLast':
      if (!MOCK_LAST_OUT.has(n)) return 'raff/nothing-to-restore';
      if (items.length >= MOCK_MAX_QUEUE) return 'raff/queue-full';
      items.unshift(MOCK_LAST_OUT.get(n));
      MOCK_LAST_OUT.delete(n);
      MOCK_RACKS.set(n, items);
      return null;
    case 'rewind':
      MOCK_CURSOR.delete(n);
      return null;
    case 'loop': {
      if (rackKind(n) !== 'queue') return 'raff/not-queue';
      const loops = Array.from({ length: 9 }, (_, i) => SETTINGS.racks.loops?.[i] === true);
      loops[n - 1] = edit.on === true;
      SETTINGS.racks.loops = loops;
      MOCK_CURSOR.delete(n);
      return null;
    }
    default:
      return 'raff/not-queue';
  }
}

/** What `RackStore::views` shows of a locked rack's content: «••••» alone. */
function lockedItem(placedAt = Date.now()) {
  return { type: 'text', text: '••••', sourceApp: '', placedAt, hasImage: false };
}

/** `RackStore::expire_due`: a temporary rack past its time is empty. */
function expireRacks() {
  for (const [n, at] of [...MOCK_EXPIRES]) {
    if (at <= Date.now()) {
      MOCK_RACKS.delete(n);
      MOCK_EXPIRES.delete(n);
      MOCK_LAST_OUT.delete(n);
    }
  }
}

function countUse(id, counter) {
  if (!SETTINGS.learningEnabled) return;
  const entry = [...PINNED, ...RECENT].find((candidate) => candidate.id === id);
  if (!entry) return;
  entry[counter] += 1;
  entry.lastUsedAt = Math.max(Date.now(), entry.lastUsedAt + 1);
  announce();
}

const SETTINGS = {
  hotkey: 'shift+super+v',
  launchAtLogin: false,
  historyLimit: 500,
  captureEnabled: params.get('capture') !== 'off' && !MOCK_UNREADABLE_SETTINGS,
  respectConcealed: true,
  skipSecrets: false,
  ocrEnabled: false,
  excludedApps: ['com.1password.1password'],
  // «سياسة كل تطبيق» (4.1).
  appPolicies: [],
  learningEnabled: true,
  firstRunShown: false,
  appearance: 'light',
  followSystem: true,
  // The interface language (i18n-contract.md): `?lang=en` previews English.
  language: params.get('lang') === 'en' ? 'en' : 'ar',
  retentionDays: 0,
  // The defaults `storage.rs` gives (ت١١٢، ت١١٠).
  racks: {
    enabled: true,
    count: 3,
    shortcuts: Array.from({ length: 9 }, (_, i) => ({
      copy: `ctrl+alt+shift+${i + 1}`,
      paste: `ctrl+alt+${i + 1}`,
    })),
    restoreClipboard: true,
    noRestoreApps: [],
    announceNameOnly: false,
    // المرحلة ١٣: «الوتر والمبدّل», the kinds, the temporary minutes and
    // «أفرغ الرفوف عند إعادة التشغيل».
    chord: true,
    kinds: Array.from({ length: 9 }, () => 'normal'),
    temporaryMinutes: 10,
    clearOnRestart: false,
    // المرحلة ١٣ب: «اطلب التأكيد قبل الفتح».
    lockedConfirm: true,
  },
};

// 3.2 design review: `?racks=queues` names the racks (`&names=a,b,c`,
// `&symbols=…`) and fills a repeating queue (rack 2) and a temporary one
// (rack 3), with `&values=…` as the queues' values.
if (params.get('racks') === 'queues') {
  const list = (key, fallback) => (params.get(key) ?? fallback).split(',');
  const values = list('values', 'Sultan,Rafha,12345,sultan@example.com');
  Object.assign(SETTINGS.racks, {
    kinds: ['normal', 'queue', 'temporaryQueue', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal'],
    names: list('names', 'Signature,Form,Visit'),
    symbols: list('symbols', ',,'),
    loops: [false, true],
  });
  const value = (text) => ({ type: 'text', text, sourceApp: 'Numbers', placedAt: now - 2 * MIN, hasImage: false });
  MOCK_RACKS.set(1, [value(values[0])]);
  MOCK_RACKS.set(2, values.map(value));
  MOCK_RACKS.set(3, values.slice(0, 3).map(value));
  MOCK_CURSOR.set(2, 1);
  MOCK_LAST_OUT.set(3, value(values[3] ?? values[0]));
  MOCK_EXPIRES.set(3, now + 10 * MIN);
}

// Design review (المرحلة ١٣ب): `?locked=none` is a Mac with no Secure Enclave;
// `?away=N` says rack N was locked on another Mac.
const MOCK_LOCKED_AVAILABLE = params.get('locked') !== 'none';
const MOCK_AWAY = new Set((params.get('away') ?? '').split(',').filter(Boolean).map(Number));

// Design review (المرحلة ١٣): `?kinds=temporary,queue` gives racks 1, 2, …
// those kinds from the start, with what `?racks=demo` put on them.
if (params.get('kinds')) {
  params
    .get('kinds')
    .split(',')
    .slice(0, 9)
    .forEach((kind, i) => {
      if (['normal', 'queue', 'temporary', 'locked'].includes(kind)) SETTINGS.racks.kinds[i] = kind;
    });
  for (const [n, items] of MOCK_RACKS) {
    if (rackKind(n) === 'temporary' && items.length) MOCK_EXPIRES.set(n, now + SETTINGS.racks.temporaryMinutes * 60_000);
    if (rackKind(n) === 'locked' && items.length) MOCK_RACKS.set(n, [lockedItem(items[0].placedAt)]);
  }
}

const MOCK_DIAGNOSTICS = {
  schema: 4,
  build: 'debug',
  accessibility: 'granted',
  capture: { enabled: true, alive: true, paused: 'off' },
  settings: {
    historyLimit: 500,
    retentionDays: 0,
    appearance: 'system',
    launchAtLogin: false,
    learningEnabled: true,
    respectConcealed: true,
    excludedCount: 1,
    hotkeyIsDefault: true,
    racks: {
      enabled: true,
      count: 3,
      shortcutsAreDefault: true,
      restoreClipboard: true,
      noRestoreCount: 0,
      chord: true,
      clearOnRestart: false,
      lockedConfirm: true,
      kinds: { normal: 3, queue: 0, temporary: 0, locked: 0 },
    },
  },
  counts: { history: 7, pinned: 1 },
  storage: { unreadableLayer: false },
  recent: [{ op: 'paste', result: 'ok', ms: 180, agoS: 40 }],
  uptimeS: 5400,
};

const MOCK_SEND = {
  sent: { status: 'sent', id: 128 },
  failed: { status: 'failed', reason: 'network' },
  limited: { status: 'rateLimited', retryAfterS: 1500 },
  rejected: { status: 'rejected', code: 400, error: 'invalid_field', field: 'os_version' },
};

// A neutral grey square, so the attachment states can be reviewed.
const MOCK_IMAGE = {
  mime: 'image/png',
  bytes: 284_312,
  width: 1280,
  height: 800,
  thumb:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="#d9d9d9"/></svg>'),
};
let mockImage = null;

export function mockInvoke(cmd, args = {}) {
  return Promise.resolve()
    .then(() => answer(cmd, args))
    .then((result) => {
      if (CHANGES.has(cmd)) announce();
      return result;
    });
}

function answer(cmd, args) {
  switch (cmd) {
    case 'get_state':
      return Promise.resolve(structuredClone({
        pinned: PINNED,
        history: RECENT,
        settings: SETTINGS,
        axTrusted: MOCK_AX_TRUSTED,
        version: '6.0.1',
        captureAlive: true,
        capturePause: { kind: MOCK_PAUSE, minutesLeft: MOCK_PAUSE === 'timed' ? 12 : null },
        unreadableLayer: false,
        unreadableSettings: MOCK_UNREADABLE_SETTINGS,
        pastePermissionNeeded: MOCK_PASTE_PERMISSION_NEEDED,
      }));
    case 'get_settings':
      return Promise.resolve(structuredClone({
        settings: SETTINGS,
        axTrusted: false,
        version: '6.0.1',
        unreadableSettings: MOCK_UNREADABLE_SETTINGS,
        captureAlive: true,
        capturePause: { kind: MOCK_PAUSE, minutesLeft: MOCK_PAUSE === 'timed' ? 12 : null },
        pastePermissionNeeded: MOCK_PASTE_PERMISSION_NEEDED,
        unreadableRacks: MOCK_UNREADABLE_RACKS,
      }));
    case 'resume_capture':
      MOCK_PAUSE = 'off';
      return Promise.resolve(null);
    case 'restart_app':
      return Promise.resolve(null);
    case 'paste_item':
      countUse(args.id, 'pasteCount');
      return Promise.resolve(true);
    case 'copy_item':
      countUse(args.id, 'copyCount');
      return Promise.resolve(null);
    // The content commands (2.1), as Rust: the whole text, and a worked-out
    // text pasted or copied with nothing added to history.
    case 'get_item_text': {
      const entry = [...PINNED, ...RECENT].find((candidate) => candidate.id === args.id);
      if (!entry) return Promise.reject('raff/not-found');
      if (entry.type === 'image') return Promise.reject('raff/no-text');
      return Promise.resolve(entry.text);
    }
    case 'paste_text':
      return Promise.resolve(true);
    case 'ocr_item':
      return Promise.resolve({ text: 'Invoice #80421\nTotal 165 SAR\nRef 00412', arabic: true });
    case 'copy_text':
      return Promise.resolve(null);
    // The custom transforms (3.5), held for the page's life.
    case 'list_transforms':
      return Promise.resolve(structuredClone(MOCK_TRANSFORMS));
    case 'save_transforms':
      MOCK_TRANSFORMS = structuredClone(args.transforms ?? []);
      return Promise.resolve(structuredClone(MOCK_TRANSFORMS));
    // The full text, folded and trimmed the way the panel's own filter does.
    case 'search_items': {
      const needle = normalizeArabic(String(args.query ?? '').trim());
      if (!needle) return Promise.resolve([]);
      return Promise.resolve(
        [...PINNED, ...RECENT]
          .filter((entry) => normalizeArabic(entry.text).includes(needle))
          .map((entry) => entry.id)
      );
    }
    // «موضع المطابقة» (3.1), as snippet.rs answers it: the places in the
    // text, else in a pinned name. Sentence and paragraph are the line.
    case 'find_in_item': {
      const entry = [...PINNED, ...RECENT].find((candidate) => candidate.id === args.id);
      if (!entry) return Promise.resolve({ source: null, context: null, hits: [], total: 0 });
      const phrase = normalizeArabic(String(args.query ?? '').trim());
      const where = (text) => {
        const ranges = phrase ? highlightRanges(text, phrase) : [];
        return ranges.map(([start, end]) => {
          const from = text.lastIndexOf('\n', start - 1) + 1;
          const next = text.indexOf('\n', end);
          const to = next < 0 ? text.length : next;
          return { start, end, sentence: [from, to], paragraph: [from, to] };
        });
      };
      for (const [source, text] of [['text', entry.text], ['label', entry.isPinned ? entry.label : null]]) {
        if (!text) continue;
        const hits = where(text);
        if (hits.length) {
          return Promise.resolve({ source, context: source === 'text' ? null : text, hits, total: hits.length });
        }
      }
      return Promise.resolve({ source: null, context: null, hits: [], total: 0 });
    }
    // IMP-05: the browser has no save or open panel; a sample answer. 5.3:
    // as Rust, a short password is refused before the panel.
    case 'export_backup': {
      if (typeof args?.password === 'string' && [...args.password].length < 8) return Promise.reject('raff/backup-password-short');
      const parts = args?.parts ?? {};
      return Promise.resolve({
        saved: true,
        items: parts.pinned ? PINNED.length : 0,
        pictures: 0,
        picturesLeft: 0,
        templates: 0,
        transforms: 0,
        settings: Boolean(parts.settings),
      });
    }
    // Fix 1: the sample file is encrypted (5.3): sealed until `unlock_backup`
    // opens it with the sample password, «12345678».
    case 'inspect_backup':
      return Promise.resolve({ chosen: true, token: 'mock-backup', encrypted: true, locked: true });
    case 'unlock_backup':
      if (typeof args?.password === 'string' && args.password !== '12345678') return Promise.reject('raff/backup-wrong-password');
      return Promise.resolve({
        chosen: true,
        token: 'mock-backup',
        encrypted: true,
        locked: false,
        parts: { pinned: true, pictures: true, settings: true, transforms: true },
        pinned: 2,
        newPinned: 1,
        templates: 1,
        newTemplates: 1,
        pictures: 2,
        newPictures: 2,
        transforms: 1,
        newTransforms: 1,
        settings: { ...SETTINGS, appearance: 'dark', followSystem: false, racks: { ...(SETTINGS.racks ?? {}), count: 2 } },
        racksInFile: true,
      });
    case 'discard_backup':
      return Promise.resolve(null);
    // As Rust, it announces when it added something: the sample adds one.
    case 'import_backup': {
      const extra = {
        templatesAdded: args.pinned === false ? 0 : 1,
        picturesAdded: args.pictures ? 2 : 0,
        picturesSkipped: 0,
        transformsAdded: args.transforms ? 1 : 0,
        transformsSkipped: 0,
      };
      if (args.pinned === false) return Promise.resolve({ imported: true, added: 0, skipped: 0, ...extra, settings: { ...SETTINGS }, racksInFile: true });
      PINNED.push({ ...PINNED[0], id: `imported-${PINNED.length}`, text: 'عنصر مستورد', label: undefined });
      return Promise.resolve({ imported: true, added: 1, skipped: 0, ...extra, settings: { ...SETTINGS }, racksInFile: true });
    }
    // IMP-07, as Rust: pinned items only, trimmed, capped, blank clears.
    case 'set_label': {
      const entry = PINNED.find((item) => item.id === args.id);
      if (!entry) return Promise.reject('raff/label-not-pinned');
      const label = String(args.label ?? '').trim();
      if ([...label].length > 40) return Promise.reject('raff/label-too-long');
      if (label) entry.label = label;
      else delete entry.label;
      return Promise.resolve(null);
    }
    case 'reorder_pinned': {
      const ids = args.ids ?? [];
      const matchesShelf =
        ids.length === PINNED.length &&
        new Set(ids).size === ids.length &&
        ids.every((id) => PINNED.some((entry) => entry.id === id));
      if (!matchesShelf) return Promise.reject(new Error('ترتيب المثبتات لا يطابق المحفوظ'));
      const reordered = ids.map((id, order) => ({
        ...PINNED.find((entry) => entry.id === id),
        pinnedOrder: order,
      }));
      PINNED.splice(0, PINNED.length, ...reordered);
      return Promise.resolve(null);
    }
    case 'clear_history':
      pendingDelete = null;
      RECENT.length = 0;
      return Promise.resolve(null);
    case 'clear_learning':
      MOCK_DISMISSED.clear();
      for (const entry of [...PINNED, ...RECENT]) {
        entry.copyCount = 0;
        entry.pasteCount = 0;
        entry.lastUsedAt = entry.createdAt;
      }
      return Promise.resolve(null);
    case 'toggle_pin': {
      const pinnedIndex = PINNED.findIndex((entry) => entry.id === args.id);
      if (pinnedIndex >= 0 && args.isPinned === false) {
        const [entry] = PINNED.splice(pinnedIndex, 1);
        entry.isPinned = false;
        // As the backend does: back to its place in time with its date.
        // Older than every row in history, it is not taken back; into an
        // empty history, it is.
        const older =
          RECENT.length > 0 && RECENT.every((other) => entry.createdAt < other.createdAt);
        // Past the retention period the age limit is the reason (ت٢٩).
        const pastRetention =
          SETTINGS.retentionDays > 0 &&
          entry.createdAt < Date.now() - SETTINGS.retentionDays * 86_400_000;
        if (pastRetention || older) {
          return Promise.resolve({
            isPinned: false,
            removed: true,
            reason: pastRetention ? 'retention' : 'olderThanHistory',
          });
        }
        RECENT.push(entry);
        RECENT.sort((a, b) => b.createdAt - a.createdAt);
        return Promise.resolve({ isPinned: false, removed: false });
      }
      const recentIndex = RECENT.findIndex((entry) => entry.id === args.id);
      if (recentIndex >= 0 && args.isPinned === true) {
        const [entry] = RECENT.splice(recentIndex, 1);
        entry.isPinned = true;
        PINNED.push(entry);
        return Promise.resolve({ isPinned: true, removed: false });
      }
      if (pinnedIndex >= 0) return Promise.resolve({ isPinned: true, removed: false });
      if (recentIndex >= 0) return Promise.resolve({ isPinned: false, removed: false });
      return Promise.reject(new Error('العنصر غير موجود'));
    }
    case 'delete_item': {
      const layer = PINNED.some((entry) => entry.id === args.id) ? PINNED : RECENT;
      const index = layer.findIndex((entry) => entry.id === args.id);
      if (index < 0) return Promise.reject(new Error('العنصر غير موجود'));
      const [entry] = layer.splice(index, 1);
      const token = `mock-delete-${++deleteSequence}`;
      pendingDelete = { token, layer, index, entry };
      return Promise.resolve({ token });
    }
    case 'undo_delete':
      if (pendingDelete?.token !== args.token) {
        return Promise.reject(new Error('انتهت مهلة التراجع عن الحذف'));
      }
      pendingDelete.layer.splice(pendingDelete.index, 0, pendingDelete.entry);
      {
        const standing = pendingDelete.entry.id;
        pendingDelete = null;
        return Promise.resolve(standing);
      }
    case 'commit_delete':
      if (pendingDelete?.token === args.token) pendingDelete = null;
      return Promise.resolve(null);
    // Templates (4.2), held for the page's life.
    case 'list_templates':
      return Promise.resolve(structuredClone(MOCK_TEMPLATES.filter((t) => PINNED.some((entry) => entry.id === t.itemId))));
    case 'save_template':
      if (!args?.template) return Promise.resolve(null);
      MOCK_TEMPLATES = [...MOCK_TEMPLATES.filter((t) => t.itemId !== args.template.itemId), structuredClone(args.template)];
      announce('raff://templates-changed');
      return Promise.resolve(structuredClone(args.template));
    case 'remove_template':
      MOCK_TEMPLATES = MOCK_TEMPLATES.filter((t) => t.itemId !== args.itemId);
      announce('raff://templates-changed');
      return Promise.resolve(null);
    case 'template_sources':
      return Promise.resolve({
        clipboard: args.clipboard ? 'INV-80421' : null,
        racks: (args.racks ?? [])
          .filter((n) => MOCK_RACKS.get(n)?.[0]?.type !== 'image' && MOCK_RACKS.has(n))
          .map((n) => ({ n, text: MOCK_RACKS.get(n)[0].text })),
      });
    // «الأكثر استخدامًا» (4.2): `?used=demo` starts with the section on. The
    // ranking is Rust's (usage.rs); here the most pasted come first.
    // «وضع العرض» (5.1): `?presenting=1` shows the preview as it is shared.
    case 'presentation_state':
      return Promise.resolve(new URLSearchParams(globalThis.location?.search ?? '').get('presenting') === '1');
    case 'get_usage':
      return Promise.resolve({
        enabled: mockUsageOn,
        learning: SETTINGS.learningEnabled,
        ids:
          mockUsageOn && SETTINGS.learningEnabled
            ? [...PINNED, ...RECENT]
                .filter((e) => e.type !== 'image' && (e.pasteCount >= 2 || e.copyCount >= 3) && !MOCK_DISMISSED.has(e.id))
                .sort((a, b) => b.pasteCount * 5 + b.copyCount - (a.pasteCount * 5 + a.copyCount))
                .map((e) => e.id)
            : [],
      });
    case 'set_usage_section':
      mockUsageOn = Boolean(args.enabled);
      announce('raff://usage-changed');
      return Promise.resolve(null);
    case 'dismiss_suggestion':
      MOCK_DISMISSED.add(args.id);
      announce('raff://usage-changed');
      return Promise.resolve(null);
    case 'learning_summary':
      return Promise.resolve(
        [...PINNED, ...RECENT].slice(0, 5).map((i) => ({
          text: i.text,
          type: i.type,
          copyCount: i.copyCount,
          pasteCount: i.pasteCount,
          lastUsedAt: i.lastUsedAt,
        }))
      );
    case 'saved_from_app': {
      const from = (item) => item.sourceAppBundleId === args.bundleId;
      return Promise.resolve({ onDisk: RECENT.filter(from).length, inMemory: 0, pinned: PINNED.filter(from).length });
    }
    case 'forget_from_app': {
      const before = RECENT.length;
      for (let i = RECENT.length - 1; i >= 0; i--) if (RECENT[i].sourceAppBundleId === args.bundleId) RECENT.splice(i, 1);
      return Promise.resolve(before - RECENT.length);
    }
    case 'exclude_app': {
      if (!args.bundleId) return Promise.reject('raff/no-source');
      const added = !SETTINGS.excludedApps.includes(args.bundleId);
      if (added) SETTINGS.excludedApps = [...SETTINGS.excludedApps, args.bundleId];
      MOCK_LAST_EXCLUDED = added ? args.bundleId : null;
      const from = (item) => item.sourceAppBundleId === args.bundleId;
      return Promise.resolve({ added, saved: { onDisk: RECENT.filter(from).length, inMemory: 0, pinned: PINNED.filter(from).length } });
    }
    case 'undo_exclude_app': {
      if (MOCK_LAST_EXCLUDED !== args.bundleId) return Promise.resolve(false);
      SETTINGS.excludedApps = SETTINGS.excludedApps.filter((id) => id !== args.bundleId);
      MOCK_LAST_EXCLUDED = null;
      return Promise.resolve(true);
    }
    case 'collect_start':
      MOCK_COLLECTION ??=
        params.get('collect') === 'demo'
          ? [
              { text: 'Raff — a keyboard-first clipboard', type: 'text', sourceApp: 'Safari' },
              { text: 'A quote from the article', type: 'text', sourceApp: 'Notes' },
              { text: 'Raff — a keyboard-first clipboard', type: 'text', sourceApp: 'Safari' },
            ]
          : [];
      announce('raff://collect', { active: true, count: MOCK_COLLECTION.length, full: false });
      return Promise.resolve({ active: true, count: MOCK_COLLECTION.length, full: false });
    case 'collect_state':
      return Promise.resolve({ active: MOCK_COLLECTION !== null, count: MOCK_COLLECTION?.length ?? 0, full: false });
    case 'collect_cancel':
    case 'collect_finish': {
      const pieces = MOCK_COLLECTION ?? [];
      const had = MOCK_COLLECTION !== null;
      MOCK_COLLECTION = null;
      announce('raff://collect', { active: false, count: 0, full: false });
      return Promise.resolve(cmd === 'collect_finish' ? pieces : had);
    }
    case 'list_running_apps':
      return Promise.resolve([
        { name: 'Safari', bundleId: 'com.apple.Safari' },
        { name: 'Notes', bundleId: 'com.apple.Notes' },
      ]);
    case 'update_settings': {
      // The racks are patched field by field, as in Rust (`RackPatch`).
      const { racks, ...rest } = args.settings ?? {};
      const languageBefore = SETTINGS.language;
      if ('language' in rest && rest.language !== 'ar' && rest.language !== 'en') {
        return Promise.reject('raff/invalid-language');
      }
      Object.assign(SETTINGS, rest);
      // Rust tells every window once, with the new language (i18n-contract §1).
      if (SETTINGS.language !== languageBefore) {
        announce('language-changed', { language: SETTINGS.language });
      }
      const kindsBefore = [...SETTINGS.racks.kinds];
      if (racks) Object.assign(SETTINGS.racks, racks);
      reconfigureRacks(kindsBefore);
      keepRacks();
      if (SETTINGS.captureEnabled) MOCK_UNREADABLE_SETTINGS = false;
      return Promise.resolve(null);
    }
    case 'get_racks':
      expireRacks();
      return Promise.resolve(structuredClone({
        enabled: SETTINGS.racks.enabled,
        racks: Array.from({ length: SETTINGS.racks.count }, (_, i) => {
          const items = MOCK_RACKS.get(i + 1) ?? [];
          const kind = rackKind(i + 1);
          const looping = rackLooping(i + 1);
          const cursor = looping && items.length ? Math.min(MOCK_CURSOR.get(i + 1) ?? 0, items.length - 1) : 0;
          // 3.2's fields only where they say something: a page reads an
          // absent one as Rust's null or false.
          const named = rackLabelPart(SETTINGS.racks.names, i + 1);
          const symbol = rackLabelPart(SETTINGS.racks.symbols, i + 1);
          return {
            n: i + 1,
            kind,
            ...(named ? { name: named } : {}),
            ...(symbol ? { symbol } : {}),
            ...(looping ? { looping, position: items.length ? cursor + 1 : null } : {}),
            ...(MOCK_LAST_OUT.has(i + 1) ? { canRestore: true } : {}),
            queued: items.length,
            expiresAt: items.length ? (MOCK_EXPIRES.get(i + 1) ?? null) : null,
            item: items[cursor] ?? null,
            sealState: kind === 'locked' && items.length ? (MOCK_AWAY.has(i + 1) ? 'otherDevice' : 'ok') : null,
          };
        }),
        lockedAvailable: MOCK_LOCKED_AVAILABLE,
      }));
    case 'put_on_rack': {
      const entry = [...PINNED, ...RECENT].find((candidate) => candidate.id === args.id);
      if (!SETTINGS.racks.enabled) return Promise.reject('raff/racks-off');
      if (!(args.n >= 1 && args.n <= SETTINGS.racks.count)) return Promise.reject('raff/no-such-rack');
      if (!entry) return Promise.reject('raff/not-found');
      const placed = {
        type: entry.type,
        text: entry.text,
        sourceApp: entry.sourceApp,
        placedAt: Date.now(),
        hasImage: entry.type === 'image',
      };
      const kind = rackKind(args.n);
      if (kind === 'locked') {
        if (!MOCK_LOCKED_AVAILABLE) return Promise.reject('raff/locked-unavailable');
        MOCK_RACKS.set(args.n, [lockedItem()]);
        MOCK_AWAY.delete(args.n);
      } else if (isQueueKind(kind)) {
        // Added at the end; a full queue refuses, nothing is dropped.
        const items = MOCK_RACKS.get(args.n) ?? [];
        if (items.length >= MOCK_MAX_QUEUE) return Promise.reject('raff/queue-full');
        MOCK_RACKS.set(args.n, [...items, placed]);
        if (kind === 'temporaryQueue') {
          MOCK_EXPIRES.set(args.n, Date.now() + SETTINGS.racks.temporaryMinutes * 60_000);
        }
      } else {
        MOCK_RACKS.set(args.n, [placed]);
        if (kind === 'temporary') {
          MOCK_EXPIRES.set(args.n, Date.now() + SETTINGS.racks.temporaryMinutes * 60_000);
        }
      }
      return Promise.resolve(null);
    }
    case 'clear_rack':
      if (!(args.n >= 1 && args.n <= 9)) return Promise.reject('raff/no-such-rack');
      MOCK_RACKS.delete(args.n);
      MOCK_EXPIRES.delete(args.n);
      MOCK_AWAY.delete(args.n);
      MOCK_LAST_OUT.delete(args.n);
      MOCK_CURSOR.delete(args.n);
      return Promise.resolve(null);
    // المرحلة ١٣ب: the secret field, sealed onto a locked rack; nothing of
    // its text is kept, here as in Rust.
    case 'seal_onto_rack':
      if (!SETTINGS.racks.enabled) return Promise.reject('raff/racks-off');
      if (!(args.n >= 1 && args.n <= SETTINGS.racks.count)) return Promise.reject('raff/no-such-rack');
      if (rackKind(args.n) !== 'locked') return Promise.reject('raff/not-locked');
      if (!String(args.text ?? '').trim()) return Promise.reject('raff/secret-invalid');
      if (!MOCK_LOCKED_AVAILABLE) return Promise.reject('raff/locked-unavailable');
      MOCK_RACKS.set(args.n, [lockedItem()]);
      MOCK_AWAY.delete(args.n);
      return Promise.resolve(null);
    // Turning it off asks the owner in Rust; `?confirm=cancel` plays a decline.
    case 'set_locked_confirm':
      if (!args.on && params.get('confirm') === 'cancel') return Promise.reject('raff/locked-cancelled');
      SETTINGS.racks.lockedConfirm = Boolean(args.on);
      return Promise.resolve(null);
    // The engine (phase 11), played until it is merged, by the contract in
    // phase12-engine-contract.md: what is on the rack is pasted where the
    // panel was opened from — here, nowhere — and the panel goes.
    case 'paste_from_rack':
      if (!SETTINGS.racks.enabled) return Promise.reject('raff/racks-off');
      if (!(args.n >= 1 && args.n <= SETTINGS.racks.count)) return Promise.reject('raff/no-such-rack');
      // Empty before Accessibility, in the panel's order: an empty rack has
      // nothing to paste, with the permission or without it.
      expireRacks();
      if (!(MOCK_RACKS.get(args.n)?.length > 0)) return Promise.reject('raff/rack-empty');
      if (rackKind(args.n) === 'locked' && MOCK_AWAY.has(args.n)) return Promise.reject('raff/locked-elsewhere');
      if (!MOCK_AX_TRUSTED) return Promise.reject('raff/needs-accessibility');
      // A queue lets go of its first once it is pasted, kept for «استعد»; a
      // repeating one moves its place on (3.2).
      if (rackLooping(args.n)) {
        const length = MOCK_RACKS.get(args.n).length;
        MOCK_CURSOR.set(args.n, ((MOCK_CURSOR.get(args.n) ?? 0) + 1) % length);
      } else if (isQueueKind(rackKind(args.n))) {
        MOCK_LAST_OUT.set(args.n, MOCK_RACKS.get(args.n).shift());
      }
      return Promise.resolve(true);
    // 3.2: a queue's values, managed (`rack_queue.rs`).
    case 'get_queue':
    case 'get_queue_text':
    case 'edit_queue':
    case 'add_to_queue': {
      if (!SETTINGS.racks.enabled) return Promise.reject('raff/racks-off');
      if (!(args.n >= 1 && args.n <= SETTINGS.racks.count)) return Promise.reject('raff/no-such-rack');
      expireRacks();
      if (!isQueueKind(rackKind(args.n))) return Promise.reject('raff/not-queue');
      if (cmd === 'get_queue_text') {
        const items = queueItems(args.n);
        const start = rackLooping(args.n) ? (MOCK_CURSOR.get(args.n) ?? 0) : 0;
        return Promise.resolve(
          [...items.slice(start), ...items.slice(0, start)].filter((i) => i.type !== 'image').map((i) => i.text)
        );
      }
      if (cmd === 'edit_queue') {
        const refused = editQueue(args.n, args.edit);
        if (refused) return Promise.reject(refused);
      }
      if (cmd === 'add_to_queue') {
        const values = Array.isArray(args.values) ? args.values : [];
        if (!values.length || values.length > MOCK_MAX_QUEUE) return Promise.reject('raff/batch-invalid');
        const items = queueItems(args.n);
        if (values.length > MOCK_MAX_QUEUE - items.length) return Promise.reject('raff/queue-room');
        const source = [...PINNED, ...RECENT].find((candidate) => candidate.id === args.id);
        const placedAt = Date.now();
        MOCK_RACKS.set(args.n, [
          ...items,
          ...values.map((text) => ({ type: 'text', text, sourceApp: source?.sourceApp ?? '', placedAt, hasImage: false })),
        ]);
        if (rackKind(args.n) === 'temporaryQueue') {
          MOCK_EXPIRES.set(args.n, placedAt + SETTINGS.racks.temporaryMinutes * 60_000);
        }
      }
      return Promise.resolve(queueView(args.n));
    }
    // Nothing clashes in the browser: no other shortcuts to meet.
    case 'check_hotkey':
      return Promise.resolve([]);
    // Design-review sample thumbnail, so the image row renders the way it
    // does in the app (the real command returns the stored PNG). Drawn in the
    // «المدّ» teal ramp: sky teal 50, sun teal 400, hills teal 600.
    case 'get_image':
      return Promise.resolve('data:image/png;base64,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');
    case 'ax_status':
      return Promise.resolve(false);
    // The browser has no window to widen: the preview opens on the left of a
    // page wide enough for both (gallery frames are 816 wide).
    case 'panel_preview_side':
      return Promise.resolve(window.innerWidth >= 816 ? 'left' : null);
    case 'set_panel_preview':
      return Promise.resolve(null);
    // Design-review sample: shows the richest "update available" state. Events
    // don't fire outside Tauri, so download resolves straight to "installed".
    case 'check_for_update':
      updateFound = true;
      return Promise.resolve({
        status: 'available',
        currentVersion: '6.0.1',
        version: '6.0.2',
        date: '2026-10-01',
        notes: 'تحسينات في الأداء وإصلاحات متفرّقة.\nدعم إعادة التشغيل بعد التحديث.',
      });
    case 'download_and_install_update':
    case 'restart_to_update':
      return Promise.resolve(null);
    // As in Rust: what a check found is handed to the window, not asked again.
    case 'open_updates':
      updateIntent = updateFound ? 'found' : true;
      return Promise.resolve(null);
    case 'consume_update_intent': {
      const claimed = updateIntent;
      updateIntent = false;
      if (claimed === 'found') return mockInvoke('check_for_update');
      return Promise.resolve(claimed);
    }

    // Report window. `?send=sent|failed|limited|rejected` picks the answer.
    case 'report_prepare':
      return Promise.resolve({
        kind: args.kind,
        category: args.category,
        description: args.description.trim(),
        appVersion: '6.0.1',
        os: 'macos',
        osVersion: '15.4',
        arch: 'arm64',
        locale: 'ar',
        test: true,
        idempotencyKey: '3f6c1a52-8e0b-4c7d-9a14-2b5e7d90c831',
        diagnosticsJson: JSON.stringify(MOCK_DIAGNOSTICS, null, 2),
        image: mockImage,
        endpointHost: 'app-reports.isultantf.workers.dev',
      });
    case 'report_send':
      return new Promise((resolve) =>
        setTimeout(() => resolve(MOCK_SEND[params.get('send') ?? 'sent'] ?? MOCK_SEND.sent), 600)
      );
    case 'report_pick_image':
    case 'report_paste_image':
      mockImage = MOCK_IMAGE;
      return new Promise((resolve) => setTimeout(() => resolve(MOCK_IMAGE), 400));
    case 'report_remove_image':
      mockImage = null;
      return Promise.resolve(null);
    case 'answer_capture_consent':
      SETTINGS.captureEnabled = Boolean(args.start);
      return Promise.resolve(null);

    default:
      return Promise.resolve(null);
  }
}

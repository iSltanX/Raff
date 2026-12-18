// What every Settings module shares: the settings as last read, the one
// queue that saves them, the window's status line, and the texts the page
// draws from `src/locales/{ar,en}/settings.json`.
//
// The modules (one per tab, `settings/<tab>.js`) wire their own controls when
// imported and export `render(state)`, which `settings.js` calls on each load.

import { api } from '../store.js';
import { direction, t } from '../i18n.js';
import { hotkeyDisplay, rackShortcutList } from '../logic.js';

export const el = (id) => document.getElementById(id);

/** The window's live state, shared by the modules. */
export const state = {
  /** The settings as last read from Rust (null before the first load). */
  settings: null,
  /** The panel's hotkey badge is waiting for a combination. */
  recording: false,
  /** A rack's badge waiting for a combination: `{ badge, n, kind }`, or null.
   *  One recorder at a time, the panel's or a rack's. */
  rackRecording: null,
};

/** A new window: nothing carried over from one mounted before it (the
 *  tests mount several in one process). */
export function resetState() {
  state.settings = null;
  state.recording = false;
  state.rackRecording = null;
  saveTail = Promise.resolve();
  clearTimeout(dataStatusTimer);
}

/** Calls the modules make into one another without importing each other:
 *  set once by `settings.js` and the module that owns each. */
export const hooks = {
  /** Reads the store and redraws every tab (`settings.js`). */
  load: async () => {},
  /** Ends whichever badge is recording (`general.js`). */
  stopRecording: () => {},
  /** Says why the panel's hotkey was refused (`general.js`). */
  hotkeyError: () => {},
  /** The racks' page was opened: what is on them now (`racks.js`). */
  showRacks: async () => {},
  /** A rack's badge recorded `accel` (`racks.js`). */
  recordRack: async () => {},
  /** A rack's badge back to what is saved (`racks.js`). */
  showRackKeys: () => {},
  /** What macOS does with a shared shortcut (`settings.js`, `sharedUse`). */
  sharedUse: () => null,
  /** Stops the last window's language listener (`settings.js`). */
  languageOff: () => {},
};

/** «الرفوف» as Settings holds them, with Rust's defaults for anything a
 *  store from before them does not have (`RackSettings::default`). */
export function racksOf(from) {
  const racks = from?.racks ?? {};
  return {
    enabled: racks.enabled ?? true,
    count: racks.count ?? 3,
    shortcuts: racks.shortcuts ?? [],
    restoreClipboard: racks.restoreClipboard ?? true,
    noRestoreApps: racks.noRestoreApps ?? [],
    announceNameOnly: racks.announceNameOnly ?? false,
    chord: racks.chord ?? true,
    clearOnRestart: racks.clearOnRestart ?? false,
    kinds: Array.isArray(racks.kinds) ? racks.kinds : [],
    temporaryMinutes: racks.temporaryMinutes ?? 10,
    lockedConfirm: racks.lockedConfirm ?? true,
  };
}

/** Settings with a saved patch laid over them. `racks` is patched field by
 *  field, as Rust does (`RackPatch`). */
export function withPatch(current, patch) {
  const next = { ...current, ...patch };
  if (patch.racks) next.racks = { ...racksOf(current), ...patch.racks };
  return next;
}

/** All nine racks' shortcuts as they stand, rack `n`'s replaced by `keys`
 *  (`{ copy }`, `{ paste }` or both). Rust takes the whole list. */
export function withRackKeys(from, n, keys) {
  const list = rackShortcutList(racksOf(from).shortcuts);
  list[n - 1] = { ...list[n - 1], ...keys };
  return list;
}

/** Keys inside a line of words: isolated, so ⌘ and the digits keep their
 *  order in either direction. */
export const isolate = (accel) => `\u2066${hotkeyDisplay(accel)}\u2069`;

/** Switches and checkboxes are ARIA-driven: aria-checked is the state, and
 *  the stylesheet draws from it. */
export function setChecked(id, value) {
  el(id).setAttribute('aria-checked', String(Boolean(value)));
}

/** Writes `text` only when it changed: a live region would read the same
 *  words again. */
export function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

/**
 * Which way a row of tabs or segments moves for an arrow key: the toolbar
 * follows the interface's direction, so «next» is ArrowLeft in Arabic and
 * ArrowRight in English. Returns the next index, or null for another key.
 */
export function arrowIndex(key, index, length) {
  const forward = direction() === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
  const back = direction() === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
  if (key === forward) return (index + 1) % length;
  if (key === back) return (index - 1 + length) % length;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  return null;
}

// ─── The page's own texts ─────────────────────────────────────────────────
// The markup names its texts by key: `data-i18n` for the text,
// `data-i18n-attr="aria-label:key;title:key"` for attributes. A text may mark
// a run that keeps its own direction (macOS, ⌃⌥V) as `[[macOS]]`: it is drawn
// as a <bdi>, never through innerHTML.

/** `text` as nodes: plain runs and `[[…]]` runs isolated in <bdi>. */
export function textNodes(text) {
  const nodes = [];
  const pattern = /\[\[([^\]]*)\]\]/gu;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) nodes.push(document.createTextNode(text.slice(at, match.index)));
    const bdi = document.createElement('bdi');
    bdi.textContent = match[1];
    nodes.push(bdi);
    at = match.index + match[0].length;
  }
  if (at < text.length) nodes.push(document.createTextNode(text.slice(at)));
  return nodes;
}

/** `[[…]]` marks taken out, for attributes and plain text. */
export const plain = (text) => text.replace(/\[\[([^\]]*)\]\]/gu, '$1');

/** Fills `node` with the text for `key`, its `[[…]]` runs isolated. */
export function fill(node, key, params) {
  const text = t(key, params);
  if (!text.includes('[[')) {
    setText(node, text);
    return;
  }
  node.replaceChildren(...textNodes(text));
}

/** Every keyed text and attribute under `root`, in the current language. */
export function applyTexts(root = document) {
  for (const node of root.querySelectorAll('[data-i18n]')) fill(node, node.dataset.i18n);
  for (const node of root.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of node.dataset.i18nAttr.split(';')) {
      const [name, key] = pair.split(':').map((part) => part.trim());
      if (name && key) node.setAttribute(name, plain(t(key)));
    }
  }
}

// ─── The window's status line — Bottom-Row (2:8042) ──────────────────────

let dataStatusTimer = null;

/**
 * The line stays rendered and empties instead of hiding: a live region
 * unhidden and filled in one tick is often missed by VoiceOver. Empty, it
 * takes no room the «تم» button needs.
 */
export function showDataStatus(message, { error = false, duration = 4000 } = {}) {
  const dataStatus = el('data-status');
  dataStatus.classList.toggle('is-error', error);
  dataStatus.setAttribute('role', error ? 'alert' : 'status');
  dataStatus.setAttribute('aria-live', error ? 'assertive' : 'polite');
  dataStatus.textContent = message;
  clearTimeout(dataStatusTimer);
  dataStatusTimer = setTimeout(() => {
    dataStatus.textContent = '';
  }, duration);
}

// ─── Saving ───────────────────────────────────────────────────────────────

// What the backend can say about the panel's hotkey, and what رفّ says about
// it. Its own text never reaches the window: a failed write carries a local
// path and a system error (live UI audit, issue 2).
export const HOTKEY_ERRORS = {
  'raff/hotkey-needs-modifier': 'settings.hotkey.error.needsModifier',
  // ⌘C and its kin are every app's; ⌘Space and ⌘Tab are macOS's (ت١١٧).
  'raff/hotkey-shared': 'settings.hotkey.error.shared',
  'raff/hotkey-unavailable': 'settings.hotkey.error.unavailable',
};

/** Why a shared shortcut is refused, as a recorder says it. The words come
 *  first: the line is dir=auto, and a leading ⌘V would turn it around. */
export function sharedRefusal(accel) {
  const use = hooks.sharedUse(accel);
  return use
    ? t('settings.hotkey.refused.sharedUse', { keys: isolate(accel), use })
    : t('settings.hotkey.refused.everyApp', { keys: isolate(accel) });
}

// «افتح رفّ عند تسجيل الدخول» is macOS's login item: macOS may hold it for
// the user's approval, or refuse it (login_item.rs).
const LOGIN_ITEM_ERRORS = {
  'raff/login-item-needs-approval': 'settings.general.launch.needsApproval',
  'raff/login-item-failed': 'settings.general.launch.failed',
};

// Each save sends only the fields it changes (H6). Mutations run strictly in
// order so a slower earlier write can never overwrite a newer control, and
// functional patches resolve when their turn begins, so rapid double toggles
// are based on the last committed state rather than a stale snapshot.
let saveTail = Promise.resolve();

/**
 * `onError`, when given, is handed a refusal first and returns true when it
 * has said it itself (a rack's card, the import's own line); the window's
 * general words are for the rest.
 */
async function commitSettingsPatch(patch, onError) {
  // Only the changed fields go to update_settings, which lays them over what
  // the store holds now. A whole object built from this window's last view
  // would put back anything changed elsewhere since — the menu bar's «إيقاف
  // الالتقاط» undone by the next unrelated switch here (H6).
  const resolvedPatch = typeof patch === 'function' ? patch(state.settings) : patch;
  let failure = null;
  try {
    await api.updateSettings(resolvedPatch);
    state.settings = withPatch(state.settings, resolvedPatch);
  } catch (err) {
    console.error('raff: settings save failed', err);
    failure = err;
  }

  try {
    await hooks.load(); // re-sync (reverts the UI when the backend refused the change)
  } catch (err) {
    console.error('raff: settings re-sync failed', err);
    showDataStatus(t('settings.status.syncFailed'), { error: true, duration: 7000 });
    return false;
  }

  if (!failure) return true;
  if (onError?.(failure)) return false;
  if ('hotkey' in resolvedPatch) {
    hooks.hotkeyError(t(HOTKEY_ERRORS[String(failure)] ?? 'settings.hotkey.error.saveFailed'));
  } else if ('launchAtLogin' in resolvedPatch && LOGIN_ITEM_ERRORS[String(failure)]) {
    showDataStatus(t(LOGIN_ITEM_ERRORS[String(failure)]), { error: true, duration: 9000 });
  } else {
    showDataStatus(t('settings.status.saveFailed'), { error: true, duration: 6000 });
  }
  return false;
}

/** Queues a patch (or a function of the settings that returns one); resolves
 *  true once saved and the window re-read. */
export function save(patch, onError) {
  const queued = saveTail.then(() => commitSettingsPatch(patch, onError));
  // A transient reload failure must not poison every later settings change.
  saveTail = queued.catch(() => {});
  return queued;
}

/** Asking first is what makes macOS list رفّ in the pane at all; opening the
 *  pane is what the user still has to do by hand. */
export async function askForAccessibility() {
  await api.requestAccessibility().catch(() => {});
  await api.openAccessibilitySettings().catch(() => {});
}

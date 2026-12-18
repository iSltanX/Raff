// Floating panel behavior: instant filter, full keyboard control, paste.
// Clip content is ALWAYS rendered via textContent — never innerHTML.
//
// The row (re-imagining 2026-12, phase 7; report §7.1): no type box — the
// content says its kind (a link's domain in ink, code in mono, a picture's
// thumbnail and size), the source and time follow it on its line, and ⌘1–9
// stand at its end. One timeline in the day panels «اليوم» «أمس» «أقدم», the
// pinned marked in place, so ⌘1 stays the newest copy.

import { registerAreas } from './actions/areas.js';
import { registerBuiltins } from './actions/builtin.js';
import { createActionMenu } from './actions/menu.js';
import { actionContext, registry } from './actions/registry.js';
import { diag, installGlobalTraps } from './diag.js';
import { onLanguageChange, syncLanguage, t } from './i18n.js';
import { ALERT, CAPTURE_OFF, CLEAR, CLOSE, IMAGE, KEYBOARD, MOVE_DOWN, MOVE_UP, PAUSE, PIN, PIN_TOGGLE, SEARCH, SETTINGS, TRASH, contentTypeIcon, createIcon } from './icons.js';
import { hotkeyDisplay, hotkeyRefusal, timeAgo } from './logic.js';
import { captureStripEl, closeBtn, listEl, panelEl, panelHeaderEl, previewActionsEl, previewBodyEl, previewEl, previewTransformEl, searchClearEl, searchEl, settingsBtn, toastUndoEl, transformPop } from './panel/dom.js';
import { announce, deliverFeedback, dismissFeedback, enqueueMutation, errorMessage, presentToast, scheduleFeedbackDrain, showToast } from './panel/feedback.js';
import { installContextMenu, installKeys, installLegendFit, installLegendFocus, setQuickSlotsVisible } from './panel/keys.js';
import { UNAVAILABLE_CLASS, appendText, buildContent, buildMeta, endListPress, installFilters, installListPress, isGrid, markThumbUnavailable, missingThumbs, moveButton, pinnedShelfIds, render, requestThumb, setFilter, setSelection, thumbs, unavailableNote } from './panel/list.js';
import { installOverlayDismissal } from './panel/overlay.js';
import { changingTransforms, fullImages, hoverIntent, installHover, installPreview, installPreviewActions, installPreviewPress, labelFromKeys, requestPreview, resetPreview } from './panel/preview.js';
import { cancelRowDrag, installRackRail, installRackShortcutEvent, installRowDrag } from './panel/racks.js';
import { installSearch } from './panel/search.js';
import { ACCESS_TOAST_MS, DELETE_TOAST_MS, PIN_TOAST_MS, S, hooks } from './panel/state.js';
import { fillStaticWords } from './panel/static-words.js';
import { api, on } from './store.js';
diag('module:start');

// What the modules call back into (`hooks` in panel/state.js): the entry's
// own operations, bound before anything can run them.
Object.assign(hooks, {
  buildRow,
  buildThumb,
  captureStatus,
  copyItem,
  deleteItem,
  hardReload,
  hidePanel,
  openActionMenu,
  paste,
  quickSlotKey,
  recover,
  refresh,
  renderCaptureStrip,
  togglePinItem,
  undoLastDelete,
});

// The words index.html holds as keys, before anything is drawn.
fillStaticWords(document);

document.getElementById('search-glyph').replaceChildren(createIcon(SEARCH));
settingsBtn.replaceChildren(createIcon(SETTINGS));
closeBtn.replaceChildren(createIcon(CLOSE));
searchClearEl.replaceChildren(createIcon(CLEAR));

/** Quick paste: ⌘1–⌘9 choose the first nine visible rows. */
const QUICK_SLOTS = 9;
const optimisticDeletedIds = new Set();
const optimisticPins = new Map(); // item id → { generation, value }
const optimisticRestores = new Map(); // item id → deleted-row snapshot during Undo IPC
let pinMutationGeneration = 0;

/** Why an unpin left its row out of history, in the backend's words (ت٢٩). */
const UNPIN_REMOVAL_REASONS = new Set(['retention', 'olderThanHistory', 'limit']);
const unpinRemovalWords = (reason) =>
  t(`panel.unpin.removed.${UNPIN_REMOVAL_REASONS.has(reason) ? reason : 'olderThanHistory'}`);
let offeredAccessibility = false;

// The list area has three distinct states and they must never be confused:
//   'loading' — the first fetch has not answered yet
//   'ready'   — data is in hand (which may legitimately be zero items)
//   'error'   — data could not be fetched, or rendering threw
// Only 'ready' + zero items is the natural «الرفّ فارغ» empty shelf.
//MOVED let phase = 'loading';

// The webview is never destroyed — Rust orders the NSPanel in and out, and a
// concealed panel is still laid out on screen at alpha 0. So «hidden» means
// nobody can see it, not that its JavaScript stopped: every capture used to
// rebuild a thousand rows for an audience of no one.
//MOVED let isShown = false;

/** ⌘1–9: the row in that slot is chosen — ⌥ for plain text — once however
 *  long the key is held (DS-008); the repeats are still prevented, so they
 *  reach nothing else. True when `e` was one (the keyboard's, `keys.js`). */
function quickSlotKey(e) {
  if (!(e.metaKey && !e.ctrlKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code))) return false;
  const item = S.visible[Number(e.code.slice(5)) - 1];
  e.preventDefault();
  if (item && !e.repeat) {
    setSelection(item.id);
    paste(item.id, e.altKey);
  }
  return true;
}

/** Hides the panel and records it, so incoming events stop costing a rebuild. */
function hidePanel() {
  S.isShown = false;
  return api.hidePanel();
}

function buildRow(item, index, phrase = '', apps = []) {
  const row = document.createElement('div');
  row.className = 'row';
  row.id = `raff-option-${index + 1}`;
  row.dataset.id = item.id;
  row.dataset.type = item.type;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', String(item.id === S.selectedId));
  if (index < QUICK_SLOTS) row.setAttribute('aria-keyshortcuts', `Meta+${index + 1}`);
  // Counted in the whole list, as ⌘1–9 and the announced count are — not
  // within its day panel, which is a group of the listbox.
  row.setAttribute('aria-posinset', String(index + 1));
  row.setAttribute('aria-setsize', String(S.visible.length));
  if (item.id === S.selectedId) row.classList.add('selected');
  // Pinned is a row STATE (a pin mark beside its source, and the pin button
  // on hover says it with aria-pressed), so it keeps its place in time.
  if (item.isPinned) row.classList.add('is-pinned');

  if (isGrid()) return buildCard(row, item, index);

  // ── the content owns the row; its source and time follow it on its line.
  const preview = document.createElement('div');
  preview.className = 'row-preview';
  if (item.isPinned) {
    const pinned = document.createElement('span');
    pinned.className = 'sr-only';
    pinned.textContent = t('panel.row.pinned');
    preview.append(pinned);
  }
  const line = document.createElement('div');
  line.className = 'row-line';
  line.append(buildContent(row, item, phrase), buildMeta(item, phrase, apps));

  // A pinned item's name, above what it holds, in one column with it (IMP-07).
  if (item.isPinned && item.label) {
    const column = document.createElement('div');
    column.className = 'row-text';
    const name = document.createElement('div');
    name.className = 'row-label';
    name.dir = 'auto';
    appendText(name, item.label, phrase); // user-typed → text nodes only
    const comma = document.createElement('span');
    comma.className = 'sr-only';
    comma.textContent = '، ';
    column.append(name, comma, line);
    preview.append(column);
  } else {
    preview.append(line);
  }

  // ── ⌘1–9 always on the row, quiet (report §7.1). Keys are Latin, as
  // printed on the key, and isolated from the Arabic around them.
  // Past the ninth the slot stays, empty, so every row's end lines up and the
  // hover buttons cover the same room on each.
  const slot = document.createElement('kbd');
  slot.className = 'row-index';
  slot.dir = 'ltr';
  slot.setAttribute('aria-hidden', 'true');
  slot.textContent = index < QUICK_SLOTS ? `⌘${index + 1}` : '';
  const parts = [preview, slot];

  // ── the mouse's buttons, over the row's end on hover. The keyboard has the
  // same actions on ⌥P, ⌘⌫, ⌥↑↓ and in the preview, so they stay out of the
  // tab order and the listbox, which owns options and nothing else.
  const actions = document.createElement('div');
  actions.className = 'row-actions';
  actions.setAttribute('aria-hidden', 'true');
  // A press never takes the focus from the search: it would land inside a
  // part of the page hidden from a screen reader.
  actions.addEventListener('mousedown', (e) => e.preventDefault());

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.tabIndex = -1;
  pinBtn.className = 'row-action pin-btn' + (item.isPinned ? ' is-pinned' : '');
  pinBtn.replaceChildren(createIcon(item.isPinned ? PIN_TOGGLE : PIN));
  pinBtn.title = t(item.isPinned ? 'panel.row.unpin' : 'panel.row.pin');
  // A toggle: one name, its state in aria-pressed (ت٤٠). The tooltip may say
  // what a click will do; the accessible name must not flip with the state.
  pinBtn.setAttribute('aria-label', t('panel.row.pin'));
  pinBtn.setAttribute('aria-pressed', String(item.isPinned));
  pinBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePinItem(item.id, { restoreFocus: document.activeElement === pinBtn });
  });

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.tabIndex = -1;
  deleteBtn.className = 'row-action delete-btn';
  deleteBtn.title = t('panel.row.delete');
  deleteBtn.setAttribute('aria-label', t('panel.row.delete'));
  deleteBtn.replaceChildren(createIcon(TRASH));
  deleteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteItem(item.id, { restoreFocus: document.activeElement === deleteBtn });
  });
  actions.append(pinBtn, deleteBtn);

  // Only where the pinned items stand as a group they arranged. In the default
  // list they are a panel of their own; arranging happens in «مثبّت».
  if (item.isPinned && S.filter === 'pinned') {
    // Four actions float over the row's end here, not two: reserve their room.
    row.classList.add('has-reorder');
    const shelf = pinnedShelfIds();
    const at = shelf.indexOf(item.id);
    actions.prepend(
      moveButton(item.id, -1, MOVE_UP, 'move-up', t('panel.row.moveUp'), at <= 0),
      moveButton(item.id, 1, MOVE_DOWN, 'move-down', t('panel.row.moveDown'), at < 0 || at >= shelf.length - 1)
    );
  }

  /* Choosing a row IS the product's primary action, and it is one action:
     the item goes to the clipboard, gets pasted into whatever app was in
     front before رفّ opened, and STAYS on the clipboard so ⌘V repeats it.
     `paste()` in Rust does all three; the clipboard is deliberately never
     rolled back afterwards.

     Mouse and keyboard must mean the same thing, so this is exactly what
     Enter does — with ⌥ carrying the same "paste as plain text" modifier.
     Selection is still updated first so the row a toast or an error refers
     to is the row that was clicked.

     There is deliberately NO dblclick handler: a double click fires `click`
     twice, which would paste twice. Copy-without-pasting stays available as
     the secondary action on ⌘C. */
  row.addEventListener('click', (e) => chooseClicked(item.id, e.altKey));

  // The action cluster is an overlay (see .row-actions), so a resting row
  // reserves no empty block for it.
  row.append(...parts, actions);
  return row;
}

/** An image's thumbnail, loaded when it comes into view. */
function buildThumb(row, item) {
  const thumb = document.createElement('div');
  thumb.className = 'preview-thumb';
  thumb.dataset.state = 'loading';
  thumb.setAttribute('role', 'img');
  thumb.setAttribute('aria-label', item.text);
  const placeholder = document.createElement('span');
  placeholder.className = 'preview-thumb-placeholder';
  placeholder.setAttribute('aria-hidden', 'true');
  placeholder.append(createIcon(IMAGE, 'preview-thumb-icon'));
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.addEventListener('load', () => {
    thumb.dataset.state = 'ready';
  });
  // A picture that arrived but does not decode is there, just not showable.
  img.addEventListener('error', () => markThumbUnavailable(thumb, 'too-large'));
  if (thumbs.has(item.id)) img.src = thumbs.get(item.id);
  else if (missingThumbs.has(item.id)) {
    thumb.dataset.state = 'unavailable';
    row.classList.add(UNAVAILABLE_CLASS[missingThumbs.get(item.id)]);
  } else requestThumb(item.id, img, thumb);
  thumb.append(placeholder, img);
  return thumb;
}

function buildCard(row, item, index) {
  row.classList.add('is-card');
  // posinset/setsize are set by buildRow before it hands the card over.
  const media = document.createElement('div');
  media.className = 'card-media';
  const missing = document.createElement('span');
  missing.className = 'preview-missing';
  missing.textContent = unavailableNote(item.id);
  media.append(buildThumb(row, item), missing);
  if (index < QUICK_SLOTS) {
    const slot = document.createElement('kbd');
    slot.className = 'row-index';
    slot.dir = 'ltr';
    slot.setAttribute('aria-hidden', 'true');
    slot.textContent = `⌘${index + 1}`;
    media.append(slot);
  }

  // A pinned picture's name (Sultan, 2026-10-22), above the time and kind,
  // which stay.
  let name = null;
  if (item.isPinned && item.label) {
    name = document.createElement('div');
    name.className = 'card-label';
    name.dir = 'auto';
    name.textContent = item.label; // user-typed → textContent
  }

  const foot = document.createElement('div');
  foot.className = 'card-foot';
  const time = document.createElement('span');
  time.className = 'row-time';
  time.textContent = timeAgo(item.createdAt);
  if (item.isPinned) {
    // The flag is drawn for the eye; this says it to a screen reader.
    const pinned = document.createElement('span');
    pinned.className = 'sr-only';
    pinned.textContent = t('panel.row.pinned');
    time.prepend(pinned);
  }
  // The card keeps its kind glyph for the eye; its option says the source.
  const kind = document.createElement('span');
  kind.className = 'row-kind';
  kind.setAttribute('aria-hidden', 'true');
  const presentation = contentTypeIcon(item.type);
  kind.append(createIcon(presentation.asset, 'content-type-glyph'));
  foot.append(kind, time);
  if (item.sourceApp) {
    const source = document.createElement('span');
    source.className = 'sr-only';
    source.textContent = t('panel.row.from', { app: item.sourceApp });
    foot.append(source);
  }

  row.addEventListener('click', (e) => chooseClicked(item.id, e.altKey));
  row.append(...[media, name, foot].filter(Boolean));
  if (item.isPinned) {
    const flag = document.createElement('span');
    flag.className = 'row-pin-flag';
    flag.setAttribute('aria-hidden', 'true');
    flag.append(createIcon(PIN));
    row.append(flag);
  }
  return row;
}

// ─── Capture status (Figma Panel Status Strip 283:402) ────────────────────

/**
 * What the panel says when رفّ is not saving, or null when it is. Same order,
 * tone and wording as the menu bar and Settings: a capture loop that died
 * outranks capture the user turned off, which outranks a pause.
 * `blocking` is false for «skip the next copy» — everything after it saves.
 */
function captureStatus() {
  if (S.state.captureAlive === false) {
    return {
      tone: 'danger',
      icon: ALERT,
      text: t('panel.capture.stopped'),
      action: { label: t('panel.capture.restart'), run: () => api.restartApp() },
      blocking: true,
    };
  }
  if (S.state.unreadableSettings) {
    // The defaults stand in for settings.json, the exclusions list among them,
    // so capture waits for the user to look before it comes back. Review comes
    // first: «تفعيل» here would skip past the very list that was lost.
    return {
      tone: 'danger',
      icon: ALERT,
      text: t('panel.capture.unreadableSettings'),
      action: { label: t('panel.capture.review'), run: () => api.openSettings() },
      blocking: true,
    };
  }
  if (S.state.settings && S.state.settings.captureEnabled === false) {
    return {
      tone: 'info',
      icon: CAPTURE_OFF,
      text: t('panel.capture.off'),
      action: { label: t('panel.capture.enable'), stateLabel: t('panel.capture.enableCapture'), run: enableCapture },
      blocking: true,
    };
  }
  // macOS asks before every read of the clipboard, or refuses it (phase 4):
  // nothing is saved. After capture turned off, before a pause (ت٩٥), in the
  // words of results/phase-4.md; Settings says where to allow it.
  if (S.state.pastePermissionNeeded) {
    return {
      tone: 'warning',
      icon: ALERT,
      text: t('panel.capture.permission'),
      action: { label: t('panel.capture.openSettings'), run: () => api.openSettings() },
      blocking: true,
    };
  }
  const pause = S.state.capturePause;
  if (pause && pause.kind && pause.kind !== 'off') {
    const text =
      pause.kind === 'skipNext'
        ? t('panel.capture.skipNext')
        : pause.kind === 'timed'
          ? pause.minutesLeft
            ? t('panel.capture.pausedFor', { minutes: pause.minutesLeft })
            : t('panel.capture.paused')
          : t('panel.capture.pausedUntilRestart');
    return {
      tone: 'warning',
      icon: PAUSE,
      text,
      action: { label: t('panel.capture.resume'), run: () => api.resumeCapture().then(() => refresh()) },
      blocking: pause.kind !== 'skipNext',
    };
  }
  return null;
}

/**
 * A hotkey saved before its kind was refused (ت٢٢) still opens رفّ — and so
 * takes that command from every app. The panel is what it opens, so the
 * panel says so, after anything about capture itself (ت٣١). ⌘Space and ⌘Tab
 * (ت١١٧) are macOS's own — Spotlight and the app switcher — so the warning
 * names macOS for them, not every app.
 */
const SYSTEM_HOTKEYS = new Set(['super+space', 'super+tab']);

function hotkeyStatus() {
  const accel = S.state.settings?.hotkey;
  const refusal = accel ? hotkeyRefusal(accel) : null;
  if (!refusal) return null;
  const keys = `\u2066${hotkeyDisplay(accel)}\u2069`;
  return {
    tone: 'warning',
    icon: KEYBOARD,
    text:
      refusal === 'shared'
        ? t(SYSTEM_HOTKEYS.has(accel) ? 'panel.hotkey.sharedSystem' : 'panel.hotkey.sharedAll', { keys })
        : t('panel.hotkey.typing', { keys }),
    action: { label: t('panel.hotkey.change'), run: () => api.openSettings() },
    blocking: false,
  };
}

function enableCapture() {
  if (!S.state.settings) return Promise.resolve();
  return api
    .updateSettings({ captureEnabled: true })
    .then(() => refresh())
    .catch((err) => showToast(errorMessage(err), PIN_TOAST_MS, 'error'));
}

//MOVED let shownStripText = null;

function renderCaptureStrip() {
  if (!captureStripEl) return;
  const status = S.phase === 'ready' ? (captureStatus() ?? hotkeyStatus()) : null;
  if (!status) {
    captureStripEl.hidden = true;
    S.shownStripText = null;
    return;
  }
  // render() runs on every keystroke: touch the strip, and say it, only when
  // what it says changes. It is not a live region itself — one that appears
  // with its words in it is not reliably read — so its words go through the
  // permanent regions: alert when رفّ stopped, status otherwise.
  if (status.text === S.shownStripText && !captureStripEl.hidden) return;
  captureStripEl.hidden = false;
  captureStripEl.dataset.tone = status.tone;
  // Said only to a panel on screen: a hidden one is still laid out. Until it
  // is said, it counts as not shown, so the first render on screen says it.
  if (S.isShown) {
    S.shownStripText = status.text;
    announce(status.text, {
      urgent: status.tone === 'danger',
      stillWanted: () => S.shownStripText === status.text,
    });
  }
  document.getElementById('capture-strip-icon').replaceChildren(createIcon(status.icon));
  document.getElementById('capture-strip-text').textContent = status.text;
  const action = document.getElementById('capture-strip-action');
  action.textContent = status.action.label;
  action.onclick = () => {
    action.disabled = true;
    Promise.resolve(status.action.run())
      .catch((err) => deliverFeedback(errorMessage(err), { duration: PIN_TOAST_MS, kind: 'error' }))
      .finally(() => {
        action.disabled = false;
        searchEl.focus({ preventScroll: true });
      });
  };
}

async function finalizeActiveDelete() {
  const pending = S.activeDelete;
  if (!pending) return;
  S.activeDelete = null;
  dismissFeedback();
  try {
    await api.commitDelete(pending.token);
  } catch (err) {
    diag('delete:commit-failed', err);
  }
}

function locateStateItem(id) {
  for (const layer of ['pinned', 'history']) {
    const index = S.state[layer].findIndex((item) => item.id === id);
    if (index >= 0) return { layer, index, item: S.state[layer][index] };
  }
  return null;
}

function removeLocalItem(id) {
  const location = locateStateItem(id);
  if (!location) return null;
  const layer = S.state[location.layer];
  const before = layer[location.index - 1];
  const after = layer[location.index + 1];
  const [item] = S.state[location.layer].splice(location.index, 1);
  return {
    layer: location.layer,
    index: location.index,
    before: before ? { id: before.id, createdAt: before.createdAt } : null,
    after: after ? { id: after.id, createdAt: after.createdAt } : null,
    item: { ...item },
  };
}

function restoreSnapshot(target, snapshot) {
  if (!snapshot) return;
  if ([...(target.pinned ?? []), ...(target.history ?? [])].some((item) => item.id === snapshot.item.id)) {
    return;
  }
  const layer = target[snapshot.layer];
  const order = snapshot.item.pinnedOrder ?? Number.MAX_SAFE_INTEGER;
  let index;
  if (snapshot.layer === 'history') {
    // Equal-millisecond captures retain their exact stable order, but only
    // while the anchor itself has not been re-captured and moved. Otherwise
    // createdAt remains the authoritative chronological order.
    const stableAfter =
      snapshot.after?.createdAt === snapshot.item.createdAt
        ? layer.findIndex(
            (item) => item.id === snapshot.after.id && item.createdAt === snapshot.after.createdAt
          )
        : -1;
    const stableBefore =
      snapshot.before?.createdAt === snapshot.item.createdAt
        ? layer.findIndex(
            (item) => item.id === snapshot.before.id && item.createdAt === snapshot.before.createdAt
          )
        : -1;
    index = stableAfter >= 0 ? stableAfter : stableBefore >= 0 ? stableBefore + 1 : -1;
    if (index < 0) index = layer.findIndex((item) => item.createdAt < snapshot.item.createdAt);
  } else {
    index = layer.findIndex((item) => (item.pinnedOrder ?? Number.MAX_SAFE_INTEGER) > order);
  }
  if (index < 0) index = Math.min(snapshot.index, layer.length);
  layer.splice(index, 0, { ...snapshot.item });
}

function restoreLocalItem(snapshot) {
  restoreSnapshot(S.state, snapshot);
}

function focusRowAction(id, selector) {
  [...listEl.querySelectorAll('.row')]
    .find((row) => row.dataset.id === id)
    ?.querySelector(selector)
    ?.focus({ preventScroll: true });
}

/**
 * After a pin change redraws the list, focus and selection stay with the row.
 * When the row has left the list — unpinned inside «مثبّت», or not taken back
 * by history — they move as for a delete: the selection to the row beside
 * it, focus to search, never to the page.
 */
function followPinnedRow(id, { neighbour, wasSelected, restoreFocus }) {
  if (S.visible.some((item) => item.id === id)) {
    if (restoreFocus) focusRowAction(id, '.pin-btn');
    return false;
  }
  if (wasSelected && S.selectedId !== neighbour && S.visible.some((item) => item.id === neighbour)) {
    S.selectedId = neighbour;
    render();
  }
  if (restoreFocus) searchEl.focus({ preventScroll: true });
  return restoreFocus;
}

/** Focus went with a row that is no longer drawn. */
function focusIsLost() {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
}

function togglePinItem(id, { restoreFocus = false } = {}) {
  const location = locateStateItem(id);
  if (!location) return;
  const previous = location.item.isPinned;
  const next = !previous;
  const generation = ++pinMutationGeneration;
  const at = S.visible.findIndex((item) => item.id === id);
  const follow = {
    neighbour: S.visible[at + 1]?.id ?? S.visible[at - 1]?.id ?? null,
    wasSelected: S.selectedId === id,
    restoreFocus,
  };
  optimisticPins.set(id, { generation, value: next });
  location.item.isPinned = next;
  // Leaving «مثبّت»: the selection moves before the one redraw, not after.
  const selectionLeaves = follow.wasSelected && S.filter === 'pinned' && !next;
  if (selectionLeaves && follow.neighbour) S.selectedId = follow.neighbour;
  render();
  // Whether focus went to search because of this change, not the user.
  let movedFocus = followPinnedRow(id, follow);

  enqueueMutation(async () => {
    if (!locateStateItem(id) && !optimisticDeletedIds.has(id)) {
      // An earlier change in the queue took the row away (an unpin history
      // did not take back): there is nothing left to pin. A row only on its
      // way out by a delete is still the backend's, and still gets the pin.
      if (optimisticPins.get(id)?.generation === generation) optimisticPins.delete(id);
      return;
    }
    try {
      const result = await api.togglePin(id, next);
      const isPinned = typeof result?.isPinned === 'boolean' ? result.isPinned : next;
      if (optimisticPins.get(id)?.generation === generation) optimisticPins.delete(id);
      const selectedBefore = S.selectedId;
      await refresh();
      // Only what the user has not moved on from meanwhile: the selection
      // the refresh cleared because the row went, and focus that went with it.
      movedFocus =
        followPinnedRow(id, {
          neighbour: follow.neighbour,
          wasSelected: selectedBefore === id && S.selectedId === null,
          restoreFocus: follow.restoreFocus && focusIsLost(),
        }) || movedFocus;
      if (result?.removed === true) {
        // History did not take it back, and the backend says why (ت٢٩).
        deliverFeedback(unpinRemovalWords(result.reason), {
          duration: DELETE_TOAST_MS,
          kind: 'delete',
        });
        return;
      }
      deliverFeedback(t(isPinned ? 'panel.pin.done' : 'panel.unpin.done'), {
        duration: PIN_TOAST_MS,
        kind: isPinned ? 'pin' : 'unpin',
      });
    } catch (err) {
      if (optimisticPins.get(id)?.generation === generation) optimisticPins.delete(id);
      const current = locateStateItem(id);
      if (current) current.item.isPinned = previous;
      // Back to the row only from where this change put things.
      if (selectionLeaves && (S.selectedId === null || S.selectedId === follow.neighbour)) S.selectedId = id;
      render();
      const focusUntouched = movedFocus && document.activeElement === searchEl && !S.query;
      if (restoreFocus && (focusIsLost() || focusUntouched)) focusRowAction(id, '.pin-btn');
      deliverFeedback(errorMessage(err), { duration: PIN_TOAST_MS, kind: 'error' });
    }
  });
}

function deleteItem(id, { restoreFocus = false } = {}) {
  if (!id || optimisticDeletedIds.has(id)) return;
  const visibleIndex = S.visible.findIndex((item) => item.id === id);
  const snapshot = removeLocalItem(id);
  if (!snapshot) return;

  optimisticDeletedIds.add(id);
  if (S.selectedId === id) {
    S.selectedId = S.visible[visibleIndex + 1]?.id ?? S.visible[visibleIndex - 1]?.id ?? null;
  }
  render();
  if (restoreFocus) searchEl.focus({ preventScroll: true });

  enqueueMutation(async () => {
    await finalizeActiveDelete();
    try {
      const receipt = await api.deleteItem(id);
      if (!receipt?.token) throw new Error('no undo receipt');
      // The row stays marked deleted through its own refresh (Rust no longer
      // lists it either) and becomes the undo receipt in the same step, so no
      // refresh ever finds it neither — and drops its picture before «تراجع».
      await refresh();
      optimisticDeletedIds.delete(id);
      // `after`: refreshes begun from here on know of this receipt.
      S.activeDelete = { token: receipt.token, snapshot, after: S.refreshToken };
      presentToast(t('panel.delete.done'), {
        duration: DELETE_TOAST_MS,
        undo: true,
        kind: 'delete',
      });
      if (restoreFocus) toastUndoEl.focus({ preventScroll: true });
    } catch (err) {
      optimisticDeletedIds.delete(id);
      restoreLocalItem(snapshot);
      S.selectedId = id;
      render();
      presentToast(errorMessage(err), { duration: PIN_TOAST_MS, kind: 'error' });
    }
  });
}

function undoLastDelete() {
  const pending = S.activeDelete;
  if (!pending) return;
  S.activeDelete = null;
  dismissFeedback();

  // Paint the exact receipt position immediately; native storage remains the
  // authority and the refresh below verifies the durable restoration.
  restoreLocalItem(pending.snapshot);
  optimisticRestores.set(pending.snapshot.item.id, pending.snapshot);
  S.selectedId = pending.snapshot.item.id;
  render();
  // Undo removes its own focused button from the accessibility tree. Return
  // focus to the persistent combobox, whose active descendant now points at
  // the restored selected row, instead of leaving focus on a hidden element.
  searchEl.focus({ preventScroll: true });
  scheduleFeedbackDrain();

  enqueueMutation(async () => {
    try {
      const standing = await api.undoDelete(pending.token);
      // From here the backend is the authority: it may have folded the row
      // into a newer copy of it (017) rather than bring it back as it was, so
      // the painted-back snapshot must not outlive the refresh — and the
      // selection follows to the row that now stands for it (ت٤٥ ب٦).
      optimisticRestores.delete(pending.snapshot.item.id);
      if (typeof standing === 'string' && S.selectedId === pending.snapshot.item.id) {
        S.selectedId = standing;
      }
      await refresh();
    } catch (err) {
      optimisticRestores.delete(pending.snapshot.item.id);
      removeLocalItem(pending.snapshot.item.id);
      render();
      // An undo after the delete was made final is information about that
      // delete, not a failure (ت٤٥ ب٣).
      const kind = String(err) === 'raff/undo-expired' ? 'delete' : 'error';
      presentToast(errorMessage(err), { duration: PIN_TOAST_MS, kind });
    }
  });
}

// ─── Wiring ───────────────────────────────────────────────────────────────
// Each module's listeners, in the order the single file once added them.

installLegendFit();
installRowDrag();
installRackRail();
installListPress();
toastUndoEl.addEventListener('click', undoLastDelete);

// ─── Actions ──────────────────────────────────────────────────────────────

/** A click on a row or a card: the item is chosen, never previewed. */
function chooseClicked(id, plain) {
  // Copied only, the panel stays — and the hand still on the row must not
  // open what the click never asked for (2026-10-27). A hover's wait is
  // called off, a hover preview closes, and the row stays quiet to hover
  // until the pointer has been elsewhere. A preview held open by keys or a
  // right-click stays, and follows the choice.
  hoverIntent.cancel();
  S.chosenUnderPointer = id;
  if (S.previewWant?.mode === 'hover') requestPreview(null);
  // Through `setSelection`, not behind the list's back: when the panel
  // stays open after the paste, the row shown as chosen must be this one
  // (audit 012).
  setSelection(id);
  // The search field holds the active descendant: a click on a row must not
  // leave it without focus when the panel stays open after the paste.
  searchEl.focus({ preventScroll: true });
  paste(id, plain);
}

/** A paste Rust has not answered yet. One at a time (DS-001): a second click,
 * another row or ⌘1–9 meanwhile would write the clipboard again — another
 * item, perhaps, under the first ⌘V — and find the app to paste into already
 * taken. The next paste goes once this one is answered, whatever the answer. */
//MOVED let pasting = false;

function paste(id, plain, transform = null) {
  if (!id || S.pasting) return;
  S.pasting = true;
  api
    .pasteItem(id, plain, transform)
    .finally(() => {
      S.pasting = false;
    })
    .then(async (pasted) => {
      if (pasted === true) return;
      // `targetTaken` (DS-001): a paste already under way took the app to
      // paste into, so nothing was pressed for this one — but its item was
      // written. The panel never sends it while a paste is under way; should
      // one arrive anyway, the one true thing to say is where the item is,
      // and Accessibility is not the reason.
      if (pasted === 'targetTaken') {
        showToast(t('panel.paste.copied', { keys: '⁦⌘V⁩' }));
        return;
      }
      // Copied only because رفّ itself was in front — Settings, or the
      // welcome's «افتح رفّ» (009): say that, not «grant Accessibility».
      if (pasted === 'copiedOverRaff') {
        // A reason and an instruction: the reading time of the longer toasts.
        showToast(
          t('panel.paste.copiedOverRaff', { keys: '\u2066⌘V\u2069' }),
          ACCESS_TOAST_MS
        );
        return;
      }
      // `pasted: false` always means the item is safely on the clipboard —
      // Rust writes it before attempting anything else — but tells us
      // nothing about WHY the automatic paste half didn't happen. Missing
      // Accessibility is by far the common case (and the only one with a
      // concrete fix the user can act on), so ask which one this is instead
      // of leaving every fallback looking identical and unexplained.
      let trusted = true;
      try {
        trusted = await api.axStatus();
      } catch {
        // Treat an unknown status as "assume trusted" — the plain fallback
        // below still lands the item on the clipboard either way.
      }
      // The permission is optional: offer it once per session, not on every
      // paste — after that the toast only says where the item is.
      if (!trusted && !offeredAccessibility) {
        offeredAccessibility = true;
        showToast(
          t('panel.paste.copiedNeedsAccess', { keys: '\u2066⌘V\u2069' }),
          ACCESS_TOAST_MS,
          'success',
          {
            label: t('panel.action.grant'),
            onClick: () => {
              api.requestAccessibility().catch(() => {});
              api.openAccessibilitySettings().catch(() => {});
            },
          }
        );
      } else {
        showToast(t('panel.paste.copied', { keys: '\u2066⌘V\u2069' }));
      }
    })
    .catch((err) => showToast(errorMessage(err), PIN_TOAST_MS, 'error'));
}

function copyItem(id) {
  api
    .copyItem(id)
    .then(() => showToast(t('panel.copy.done')))
    .catch((err) => showToast(errorMessage(err), PIN_TOAST_MS, 'error'));
}

// Bumped on every refresh() call so a slower in-flight request can never
// clobber a fresher one, and a failed request just leaves this refresh a
// no-op instead of corrupting `state` — the next trigger (panel://shown,
// raff://changed, window focus) retries cleanly.
//MOVED let refreshToken = 0;

/** Two retries, then stop. Bounded on purpose — never a reload loop. */
const RETRY_DELAYS_MS = [250, 750];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pictures of items no longer in Rust's state (deleted, trimmed by the
 *  history limit or retention) are dropped, so what the list keeps is bounded
 *  by what it shows rather than by everything it showed this session. An item
 *  that can still come back keeps its picture: one in its delete's undo
 *  window, or one whose delete or undo is still on its way to Rust. */
function forgetPicturesOfGoneItems(next) {
  const ids = new Set([...(next.pinned ?? []), ...(next.history ?? [])].map((item) => item.id));
  for (const id of optimisticDeletedIds) ids.add(id);
  for (const snapshot of optimisticRestores.values()) ids.add(snapshot.item.id);
  if (S.activeDelete) ids.add(S.activeDelete.snapshot.item.id);
  for (const cache of [thumbs, fullImages]) {
    for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
  }
}

/**
 * Fetches state and re-renders. With `retry`, a failed fetch is attempted up
 * to two more times with a short backoff before the failure state is
 * considered.
 *
 * Resolves to one of:
 *   'ok'         — fresh data landed and was rendered
 *   'superseded' — a newer refresh took over; that one owns the outcome
 *   'failed'     — every attempt failed
 * 'superseded' must stay distinct from 'failed': a `panel://shown` arriving
 * mid-refresh is a normal race, not a fault, and must never be mistaken for
 * one and answered with a reload.
 */
async function refresh({ retry = false } = {}) {
  const token = ++S.refreshToken;
  const attempts = retry ? RETRY_DELAYS_MS.length + 1 : 1;

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      await sleep(RETRY_DELAYS_MS[attempt - 1]);
      if (token !== S.refreshToken) return 'superseded'; // superseded while backing off
      diag('refresh:retry', attempt);
    }
    try {
      // The racks beside the state: what cannot be read of them only takes
      // the chips away, never the list.
      const [next, nextRacks] = await Promise.all([
        api.getState(),
        Promise.resolve()
          .then(() => api.getRacks())
          .catch((err) => {
            diag('racks:failed', err);
            return null;
          }),
      ]);
      if (token !== S.refreshToken) return 'superseded'; // a newer refresh already won
      S.racks = nextRacks && Array.isArray(nextRacks.racks) ? nextRacks : null;
      // Keep local, immediately-painted mutations stable while their serialized
      // native commands are still in flight. The authoritative refresh after
      // each command clears these overlays.
      // The saved language, should this window have started on another.
      syncLanguage(next.settings);
      S.state = {
        ...next,
        pinned: (next.pinned ?? []).filter((item) => !optimisticDeletedIds.has(item.id)),
        history: (next.history ?? []).filter((item) => !optimisticDeletedIds.has(item.id)),
      };
      for (const item of [...S.state.pinned, ...S.state.history]) {
        const optimistic = optimisticPins.get(item.id);
        if (optimistic) item.isPinned = optimistic.value;
      }
      for (const snapshot of optimisticRestores.values()) restoreSnapshot(S.state, snapshot);
      // Rust no longer holds this receipt — «مسح السجل» made the delete final
      // (ت٤٥ ب٣): «تراجع» would offer what cannot come back. Only a refresh
      // begun after the receipt is trusted to know of it.
      if (
        S.activeDelete &&
        token > S.activeDelete.after &&
        next.undoToken !== undefined &&
        next.undoToken !== S.activeDelete.token
      ) {
        S.activeDelete = null;
        // Gone at once, not after the exit: nothing to press in the meantime.
        toastUndoEl.hidden = true;
        dismissFeedback({ animate: true });
        scheduleFeedbackDrain();
      }
      forgetPicturesOfGoneItems(next);
      S.phase = 'ready';
      diag('refresh:ok', {
        items: (next?.pinned?.length ?? 0) + (next?.history?.length ?? 0),
      });
      render();
      return 'ok';
    } catch (err) {
      if (token !== S.refreshToken) return 'superseded';
      diag('refresh:failed', err);
    }
  }

  if (token !== S.refreshToken) return 'superseded';
  // Only escalate to the failure state when there is nothing on screen. If an
  // earlier fetch succeeded, keep the last good list rather than blanking a
  // working panel over a transient hiccup.
  if (S.phase !== 'ready') {
    S.phase = 'error';
    render();
  }
  return 'failed';
}

/**
 * Forces WebKit to emit a fresh layer-tree update.
 *
 * While the panel is hidden macOS suspends its WebContent process: the layer
 * tree is frozen, rendering resources are destroyed and the layer backing
 * stores are marked volatile (all visible in
 * `log show --predicate 'process == "raff"'`). On the way back the UI process
 * keeps the old content hidden until the resumed web process delivers a new
 * layer-tree update — so when that update is slow, or the volatile backing
 * stores were purged under memory pressure, the panel is presented blank.
 * Dirtying a compositing property guarantees the update lands. This is the
 * repaint a manual reload was incidentally forcing.
 */
function forceRepaint() {
  if (!panelEl) return;
  panelEl.style.opacity = '0.999';
  void panelEl.offsetHeight; // synchronous layout flush
  const restore = () => {
    panelEl.style.opacity = '';
  };
  // rAF fires on the first frame after the web process resumes — exactly when
  // the repaint is due. Falling back to a timer keeps this safe in any host
  // without rAF; either way the worst case is opacity stuck at 0.999, which is
  // visually identical to 1.
  if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(restore);
  else setTimeout(restore, 0);
  diag('repaint');
}

/** Full frontend reload — the fallback, never the primary cure. */
function hardReload(reason) {
  diag('reload:manual', reason);
  window.location.reload();
}

/**
 * In-place recovery. «08» gives the header only the settings action, so this
 * is reached by ⌘R (and by the failure view's own button) rather than by a
 * toolbar button — the capability is preserved, the chrome stays as designed.
 */
let recovering = false;

async function recover() {
  if (recovering) return;
  recovering = true;
  diag('recover:start');
  try {
    const outcome = await refresh({ retry: true });
    if (outcome !== 'failed') {
      // 'superseded' means a concurrent refresh is already delivering fresh
      // data — recovered either way, so no reload.
      forceRepaint();
      diag('recover:soft-ok', outcome);
      return;
    }
    diag('recover:fallback-reload');
    hardReload('recover-fallback');
  } finally {
    recovering = false;
  }
}

// ─── Chrome actions ───────────────────────────────────────────────────────

// Tauri's declarative drag-region listener is unreliable after this Webview
// window is promoted to a non-activating NSPanel. Start the native drag
// explicitly from the painted header instead. Interactive descendants remain
// ordinary controls, and no resize API or NSPanel style flag is touched.
panelHeaderEl.addEventListener('mousedown', (event) => {
  if (event.button !== 0 || event.target.closest('button, input, select, textarea, a')) return;
  const nativeWindow = window.__TAURI__?.window;
  nativeWindow
    ?.getCurrentWindow()
    .startDragging()
    .catch((err) => diag('panel:drag-failed', err));
});

settingsBtn.addEventListener('click', () => api.openSettings());
closeBtn.addEventListener('click', () => hidePanel());
searchClearEl.addEventListener('click', () => {
  S.query = '';
  S.selectedId = null;
  searchEl.value = '';
  searchEl.focus();
  render();
});
installFilters();
installPreview();
installPreviewPress();

registerBuiltins(registry, {
  paste,
  copy: copyItem,
  togglePin: (id) => togglePinItem(id),
  openLabel: (id) => labelFromKeys(id),
  remove: (id) => deleteItem(id, { restoreFocus: true }),
  changingTransforms,
});
registerAreas();

/** The text selected in the preview of `id`, if any. */
function previewSelection(id) {
  if (previewEl.hidden || previewEl.dataset.id !== id) return null;
  const selection = window.getSelection?.();
  if (!selection || selection.isCollapsed || !previewBodyEl.contains(selection.anchorNode)) return null;
  return selection.toString();
}

/** What an action runs on: the item `id` as listed, and the preview's
 *  selected text. */
function itemContext(id) {
  const item = S.visible.find((entry) => entry.id === id);
  return actionContext({ items: item ? [item] : [], selection: previewSelection(id) });
}
const actionMenu = createActionMenu({
  pop: transformPop,
  menu: document.getElementById('transform-menu'),
  title: document.getElementById('transform-title'),
  note: document.getElementById('transform-note'),
  foot: document.getElementById('transform-foot'),
  host: {
    frame: panelEl,
    boundary: listEl,
    anchorFor: (ctx) =>
      ctx?.item ? [...listEl.querySelectorAll('.row[data-id]')].find((el) => el.dataset.id === ctx.item.id) : null,
    fallbackFocus: searchEl,
    // A paste still answering (DS-001): the menu waits with the choice.
    busy: () => S.pasting,
    // Its own buttons in the preview toggle it, on the click.
    keepOpenOn: () => [previewTransformEl, previewActionsEl],
    onOpenChange(mode) {
      previewTransformEl.setAttribute('aria-expanded', String(mode === 'transform'));
      previewActionsEl.setAttribute('aria-expanded', String(mode === 'all'));
    },
    onError: (err) => showToast(errorMessage(err), PIN_TOAST_MS, 'error'),
  },
});
hooks.actionMenu = actionMenu;

/** Opens the menu for `id` — `mode` 'transform' (⌃⏎) or 'all' (⌘K); false
 *  when nothing in it would run. */
function openActionMenu(id, mode) {
  if (!id) return false;
  return actionMenu.open(itemContext(id), mode);
}

// A press anywhere else closes it, as a menu does.
installOverlayDismissal(document);
installPreviewActions();
installHover();
installKeys();
installSearch();
installLegendFocus();

// ─── Events from Rust ─────────────────────────────────────────────────────

// The interface language changed (i18n.js already turned the document):
// redraw what the panel words itself — the rows' times and counts, and the
// transforms' names. The user's text is redrawn as it was.
onLanguageChange(() => {
  fillStaticWords(document);
  actionMenu.relabel();
  // The legend and the strip say themselves again in the new words.
  S.shownStripText = null;
  render();
});

on('raff://changed', () => {
  // A re-copied image heals its row; ask for missing thumbnails again.
  missingThumbs.clear();
  if (!S.isShown) {
    // The show path below refreshes before the panel appears, so a capture
    // nobody can see costs nothing until it is worth something.
    diag('changed:deferred-while-hidden');
    return;
  }
  refresh();
}).catch((err) => diag('listen:failed', err));
on('panel://shown', async () => {
  diag('event:panel-shown');
  // A press the panel was hidden under never got its release.
  endListPress();
  S.isShown = true;
  S.query = '';
  searchEl.value = '';
  S.selectedId = null;
  clearTimeout(S.countTimer);
  // The strip says itself again to whoever opens the panel now.
  S.shownStripText = null;
  resetPreview();
  actionMenu.close({ refocus: false });
  setFilter('all');
  setQuickSlotsVisible(false);
  searchEl.focus();
  // The webview stays live while hidden, so the list is already painted;
  // this only reconciles anything that changed while no event arrived.
  await refresh({ retry: true });
  listEl.scrollTop = 0;
}).catch((err) => diag('listen:failed', err));
installRackShortcutEvent();

// Rust conceals the panel on a paste, a click outside it, the hotkey and the
// menu-bar icon without the page seeing anything but a blur — which also
// happens with the panel still on screen. Rust knows, and says so.
on('panel://hidden', () => {
  diag('event:panel-hidden');
  endListPress();
  cancelRowDrag();
  actionMenu.close({ refocus: false });
  S.isShown = false;
}).catch((err) => diag('listen:failed', err));

// Belt-and-suspenders alongside panel://shown: if the panel ever regains
// focus without that IPC event landing (native window activation is a more
// reliable signal than a webview message), this still resyncs the list
// through the same guarded refresh() path — without resetting the search.
window.addEventListener('focus', () => {
  // Native activation is the more reliable signal of the two; if the IPC event
  // was ever missed, this is what puts the panel back on the refresh path.
  S.isShown = true;
  searchEl.focus();
  forceRepaint();
  refresh();
});
installContextMenu();

// Anything that escapes every local handler must not leave a silent blank
// window. Only escalate when nothing is on screen — a stray rejection (a
// decorative thumbnail, say) must not tear down a working list.
installGlobalTraps(() => {
  if (S.phase === 'ready') return;
  S.phase = 'error';
  render();
});

diag('mount:ok');

refresh({ retry: true }).then(() => {
  forceRepaint();
  searchEl.focus();
});


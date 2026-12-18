// Floating panel behavior: instant filter, full keyboard control, paste.
// Clip content is ALWAYS rendered via textContent — never innerHTML.
//
// The row (re-imagining 2026-12, phase 7; report §7.1): no type box — the
// content says its kind (a link's domain in ink, code in mono, a picture's
// thumbnail and size), the source and time follow it on its line, and ⌘1–9
// stand at its end. One timeline in the day panels «اليوم» «أمس» «أقدم», the
// pinned marked in place, so ⌘1 stays the newest copy.

import { api, on } from './store.js';
import { formatNumber, onLanguageChange, plural, syncLanguage } from './i18n.js';
import {
  dayBucket,
  filterItems,
  highlightRanges,
  hotkeyDisplay,
  hotkeyRefusal,
  parseQuery,
  timeAgo,
  TRANSFORMS,
  transformChanges,
} from './logic.js';
import { createHoverIntent } from './hover-intent.js';
import {
  SETTINGS,
  CLOSE,
  SEARCH,
  CLEAR,
  PIN,
  PIN_TOGGLE,
  TRASH,
  CHECK,
  ALERT,
  IMAGE,
  MOVE_UP,
  MOVE_DOWN,
  PAUSE,
  CAPTURE_OFF,
  KEYBOARD,
  COPY,
  LOCK,
  contentTypeIcon,
  createIcon,
} from './icons.js';
import { diag, installGlobalTraps } from './diag.js';

diag('module:start');

const panelEl = document.getElementById('panel');
const panelHeaderEl = document.getElementById('panel-header');
const searchEl = document.getElementById('search');
const searchClearEl = document.getElementById('search-clear');
const listEl = document.getElementById('list');
const panelFeedbackEl = document.getElementById('panel-feedback');
// The two announcement regions, mounted from the start and never replaced: a
// region that appears with its words already in it is not reliably read.
const feedbackAnnouncerEl = document.getElementById('feedback-announcer');
const alertAnnouncerEl = document.getElementById('alert-announcer');
const toastEl = document.getElementById('toast');
const toastIconEl = document.getElementById('toast-icon');
const toastMessageEl = document.getElementById('toast-message');
const toastUndoEl = document.getElementById('toast-undo');
const toastActionEl = document.getElementById('toast-action');
const footerHintEl = document.getElementById('footer-hint');
const filtersEl = document.getElementById('filters');
const captureStripEl = document.getElementById('capture-strip');
const settingsBtn = document.getElementById('settings-btn');
const closeBtn = document.getElementById('panel-close');
// «الرفوف» (phase 12): the band above the footer, and the folders in it.
const rackShelfEl = document.getElementById('rack-shelf');
const rackRailEl = document.getElementById('rack-rail');

document.getElementById('search-glyph').replaceChildren(createIcon(SEARCH));
settingsBtn.replaceChildren(createIcon(SETTINGS));
closeBtn.replaceChildren(createIcon(CLOSE));
searchClearEl.replaceChildren(createIcon(CLEAR));

/** Quick paste: ⌘1–⌘9 choose the first nine visible rows. */
const QUICK_SLOTS = 9;

let state = { pinned: [], history: [], settings: null, axTrusted: false };
/** `get_racks` as last read (phase 9): `{ enabled, racks: [{ n, item }] }`,
 *  or null when it could not be read — then no chips, and the mark. */
let racks = null;
let query = '';
let filter = 'all';
let selectedId = null;
let visible = []; // flat filtered list, newest first
const thumbs = new Map(); // item id → data URL, for the items still in the state
// Item id → why it has no picture, until the next refresh: 'missing' (the file
// is gone) or 'too-large' (it is there and still pastes, but has no thumbnail
// and is too large to send to the panel).
const missingThumbs = new Map();
const UNAVAILABLE_NOTE = { missing: 'الملف مفقود', 'too-large': 'المعاينة غير متاحة' };
const UNAVAILABLE_CLASS = { missing: 'is-image-missing', 'too-large': 'is-preview-unavailable' };
/** Rust's answer for a picture that is there but too large to send. */
const PREVIEW_TOO_LARGE = 'raff/preview-too-large';
const unavailableNote = (id) => UNAVAILABLE_NOTE[missingThumbs.get(id) ?? 'missing'];
const optimisticDeletedIds = new Set();
const optimisticPins = new Map(); // item id → { generation, value }
const optimisticRestores = new Map(); // item id → deleted-row snapshot during Undo IPC
let pinMutationGeneration = 0;
let toastTimer = null;
let toastExitTimer = null;
let toastGeneration = 0;
let activeDelete = null; // { token, snapshot }
const feedbackQueue = [];
let mutationQueue = Promise.resolve();

const PIN_TOAST_MS = 3000;
const DELETE_TOAST_MS = 5000;

/** Why an unpin left its row out of history, in the backend's words (ت٢٩). */
const UNPIN_REMOVAL_WORDS = Object.freeze({
  retention: 'أُلغي التثبيت، وحُذف العنصر لانتهاء مدة الاحتفاظ',
  olderThanHistory: 'أُلغي التثبيت، وحُذف العنصر لأنه أقدم من سجلّك',
  limit: 'أُلغي التثبيت، وحُذف العنصر لأن سجلّك بلغ حدّه',
});
/** Longer than PIN_TOAST_MS: this toast carries a button the user needs time
 * to read and act on, not just a status line to glance at. */
const ACCESS_TOAST_MS = 6000;
let offeredAccessibility = false;
const TOAST_EXIT_MS = 120;

// The list area has three distinct states and they must never be confused:
//   'loading' — the first fetch has not answered yet
//   'ready'   — data is in hand (which may legitimately be zero items)
//   'error'   — data could not be fetched, or rendering threw
// Only 'ready' + zero items is the natural «الرفّ فارغ» empty shelf.
let phase = 'loading';

// The webview is never destroyed — Rust orders the NSPanel in and out, and a
// concealed panel is still laid out on screen at alpha 0. So «hidden» means
// nobody can see it, not that its JavaScript stopped: every capture used to
// rebuild a thousand rows for an audience of no one.
let isShown = false;

/** «لصق محوَّلًا»: the item the open menu acts on (null while it is closed),
 *  and its active transform. Up here because `render` asks about it. */
let transformFor = null;
let transformActive = -1;

/** Hides the panel and records it, so incoming events stop costing a rebuild. */
function hidePanel() {
  isShown = false;
  return api.hidePanel();
}

// ─── Rendering ────────────────────────────────────────────────────────────

/**
 * The search field keeps DOM focus so typing always remains instant. It is a
 * combobox whose active descendant points into this listbox; visual
 * selection, aria-selected, and the announced option therefore stay as one
 * state. An option holds no control (phase 7): the row's hover buttons are
 * the mouse's, and the keyboard's are ⌥P, ⌘⌫, ⌥↑↓ and the preview.
 */
function setListStructure(hasOptions) {
  listEl.removeAttribute('aria-live');
  listEl.removeAttribute('aria-atomic');
  listEl.removeAttribute('aria-rowcount');
  if (hasOptions) {
    listEl.setAttribute('role', 'listbox');
    listEl.setAttribute('aria-label', 'عناصر الحافظة');
  } else {
    // Loading and empty/error views are status content, so expose the
    // container as a labelled region instead of an empty listbox.
    listEl.setAttribute('role', 'region');
    listEl.setAttribute('aria-label', 'حالة عناصر الحافظة');
  }
}

function syncActiveOption() {
  const selected = listEl.querySelector('.row.selected[role="option"]');
  if (selected) searchEl.setAttribute('aria-activedescendant', selected.id);
  else searchEl.removeAttribute('aria-activedescendant');
  // Expanded is whether the listbox has options to move into, selected or
  // not (audit 021 ج2).
  const hasRows = Boolean(listEl.querySelector('.row[role="option"][data-id]'));
  searchEl.setAttribute('aria-expanded', String(hasRows));
}

/**
 * Says `message` once through one of the two permanent regions — status, or
 * alert when it is a failure. Cleared, then written in a microtask, so the
 * same words twice are still two announcements. `stillWanted` lets a caller
 * drop words that went stale in between.
 */
/** The pending «N results» announcement (`announceCountSoon`). */
let countTimer = null;

function announce(message, { urgent = false, stillWanted = () => true, count = false } = {}) {
  // Anything else said meanwhile outranks a count about to be said.
  if (!count) clearTimeout(countTimer);
  const region = urgent ? alertAnnouncerEl : feedbackAnnouncerEl;
  region.textContent = '';
  queueMicrotask(() => {
    if (stillWanted()) region.textContent = message;
  });
}

/** Writes `text` into `parent` with each range in `ranges` inside a <mark>:
 *  text nodes only, so copied content never becomes markup. */
function appendMarked(parent, text, ranges) {
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parent.append(document.createTextNode(text.slice(at, start)));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(start, end);
    parent.append(mark);
    at = end;
  }
  if (at < text.length) parent.append(document.createTextNode(text.slice(at)));
}

/** Marks stop where no eye reaches: a row is one line, so what lies past its
 *  first few hundred characters is never seen, and a short phrase in a long
 *  text would otherwise make thousands of elements on every keystroke. */
const MARK_REACH = 400;
const MARK_MOST = 24;

/** A phrase match, if any, marked in `text` (the search's own fold). */
function appendText(parent, text, phrase) {
  const ranges = phrase ? highlightRanges(text.slice(0, MARK_REACH), phrase).slice(0, MARK_MOST) : [];
  appendMarked(parent, text, ranges);
}

/**
 * A web link as the row shows it: its host in ink, then what follows it —
 * path, query, fragment — quieter. Cut from the text as copied, never through
 * a URL parser, which would show «/wiki/رف» as «%D8%B1…» and an Arabic domain
 * in punycode. Only the scheme goes; anything that is not one http(s) address
 * on one line is shown as copied.
 */
function linkParts(text) {
  const match = /^https?:\/\/([^\s/?#]+)(\S*)$/iu.exec(String(text ?? '').trim());
  if (!match) return null;
  return { host: match[1], rest: match[2] === '/' ? '' : match[2] };
}

const BRAND = Symbol('brand-mark');
// The word without its shadda — the copy mark — when nothing is arriving
// (the mark «المدّ», canvas «رفّ — الهوية», board F-Mark).
const BRAND_OFF = Symbol('brand-mark-off');

function stateView(art, title, sub, extraClass = '', action = null) {
  const view = document.createElement('div');
  view.className = `state-view ${extraClass}`.trim();
  const isFailure = extraClass.split(/\s+/).includes('is-failure');
  view.setAttribute('role', isFailure ? 'alert' : 'status');
  view.setAttribute('aria-live', isFailure ? 'assertive' : 'polite');
  view.setAttribute('aria-atomic', 'true');
  const text = document.createElement('div');
  text.className = 'state-text';
  const titleEl = document.createElement('div');
  titleEl.className = 'state-title';
  titleEl.textContent = title;
  const subEl = document.createElement('div');
  subEl.className = 'state-sub';
  subEl.textContent = sub;
  text.append(titleEl, subEl);
  if (art) {
    const artEl = document.createElement('div');
    artEl.className = 'state-art';
    if (art === BRAND || art === BRAND_OFF) {
      artEl.classList.add('brand-art');
      artEl.classList.toggle('is-off', art === BRAND_OFF);
      const base = document.createElement('span');
      base.className = 'mark-base';
      artEl.replaceChildren(base);
      if (art === BRAND) {
        const card = document.createElement('span');
        card.className = 'mark-card';
        artEl.append(card);
      }
    } else {
      artEl.replaceChildren(createIcon(art));
    }
    view.append(artEl);
  }
  view.append(text);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.id = 'state-action';
    button.textContent = action.label;
    button.addEventListener('click', () => void action.run());
    view.append(button);
  }
  return view;
}

/**
 * Loading is a structural state, not an empty-content state. Figma «07 —
 * Patterns & States» uses row skeletons here, keeping the eventual list
 * geometry stable while the first native-store read is in flight.
 */
function loadingView() {
  const view = document.createElement('div');
  view.className = 'loading-state';

  const status = document.createElement('span');
  status.className = 'sr-only';
  status.setAttribute('role', 'status');
  status.textContent = 'جارٍ التحميل…';
  view.append(status);

  for (let index = 0; index < 4; index++) {
    const row = document.createElement('div');
    row.className = 'skeleton-row';
    row.setAttribute('aria-hidden', 'true');

    const preview = document.createElement('span');
    preview.className = 'skeleton-preview';
    const primary = document.createElement('span');
    primary.className = 'skeleton-block skeleton-line skeleton-line-primary';
    const secondary = document.createElement('span');
    secondary.className = 'skeleton-block skeleton-line skeleton-line-secondary';
    preview.append(primary, secondary);

    // No type box and no action placeholder: the live row has neither, so a
    // skeleton that drew one would promise a column that never arrives.
    row.append(preview);
    view.append(row);
  }

  return view;
}

/** The Arabic failure state — shown instead of a silently blank list.
 *  Deliberately carries no technical detail; the cause goes to `diag` only. */
function failureView() {
  const view = stateView(
    ALERT,
    'تعذّر عرض محتوى رفّ',
    'حدث خلل مؤقت في العرض. يمكنك إعادة تحميل الواجهة دون فقدان محتواك.',
    'is-failure'
  );
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'btn';
  action.id = 'failure-reload';
  action.textContent = 'إعادة تحميل الواجهة';
  action.addEventListener('click', () => hardReload('failure-view'));
  const hint = document.createElement('div');
  hint.className = 'state-hint';
  hint.textContent = 'أو \u2066⌘R\u2069';
  view.append(action, hint);
  return view;
}

function textScriptClass(value) {
  const text = String(value || '');
  const hasArabic = /[\u0600-\u06ff]/.test(text);
  const hasLatin = /[A-Za-z]/.test(text);
  if (hasArabic && hasLatin) return 'is-mixed';
  if (hasLatin) return 'is-latin';
  return 'is-arabic';
}

/** The part of `ranges` inside [from, to), counted from `from`. */
function sliceRanges(ranges, from, to) {
  return ranges
    .filter(([start, end]) => end > from && start < to)
    .map(([start, end]) => [Math.max(start, from) - from, Math.min(end, to) - from]);
}

/** The row's content: a link's host and the rest, code, text, or a picture
 *  with its size. Marks what the search matched. */
function buildContent(row, item, phrase) {
  if (item.type === 'image') {
    const media = document.createElement('span');
    media.className = 'preview-media';
    const size = document.createElement('span');
    size.className = 'image-size';
    // The thumbnail already says it to a screen reader («صورة ١٢٠٠×٨٠٠»).
    size.setAttribute('aria-hidden', 'true');
    appendText(size, item.text, phrase);
    const missing = document.createElement('span');
    missing.className = 'preview-missing';
    missing.textContent = unavailableNote(item.id);
    media.append(buildThumb(row, item), size, missing);
    return media;
  }
  const title = document.createElement('span');
  title.className = 'preview-title';
  const parts = item.type === 'link' ? linkParts(item.text) : null;
  if (item.type === 'link') title.classList.add('is-link');
  if (parts) {
    // The direction is the element's own, so a long address loses its end,
    // never its domain.
    title.dir = 'ltr';
    const shown = parts.host + parts.rest;
    const ranges = phrase ? highlightRanges(shown.slice(0, MARK_REACH), phrase).slice(0, MARK_MOST) : [];
    const host = document.createElement('span');
    host.className = 'link-host';
    appendMarked(host, parts.host, sliceRanges(ranges, 0, parts.host.length));
    title.append(host);
    if (parts.rest) {
      const rest = document.createElement('span');
      rest.className = 'link-rest';
      appendMarked(rest, parts.rest, sliceRanges(ranges, parts.host.length, shown.length));
      title.append(rest);
    }
    return title;
  }
  if (item.type === 'link') {
    title.dir = 'ltr';
  } else {
    title.classList.add(textScriptClass(item.text));
    if (item.type === 'code') title.classList.add('is-code');
    title.dir = 'auto';
  }
  appendText(title, item.text, phrase); // clip content → text nodes only
  return title;
}

/** Where the phrase, or failing it an app «من:» named, occurs in a source. */
function sourceRanges(source, phrase, apps) {
  const byPhrase = phrase ? highlightRanges(source, phrase) : [];
  if (byPhrase.length > 0) return byPhrase;
  for (const app of apps) {
    const ranges = highlightRanges(source, app);
    if (ranges.length > 0) return ranges;
  }
  return [];
}

/** «المصدر · الوقت», right after the content. A screen reader hears a comma
 *  where the eye sees the dot. */
function buildMeta(item, phrase, apps) {
  const meta = document.createElement('span');
  meta.className = 'row-meta';
  // Where the content ends, for the ear: the eye has the gap.
  const after = document.createElement('span');
  after.className = 'sr-only';
  after.textContent = '، ';
  meta.append(after);
  if (item.isPinned) {
    // Pinned, marked in place for the eye; «مثبّت» is said at the row's start.
    const flag = document.createElement('span');
    flag.className = 'row-pin-mark';
    flag.setAttribute('aria-hidden', 'true');
    flag.append(createIcon(PIN));
    meta.append(flag);
  }
  if (item.sourceApp) {
    const source = document.createElement('span');
    source.className = 'row-source';
    source.dir = 'auto';
    // A row found by its app («من: Safari», or the phrase itself) shows why.
    appendMarked(source, item.sourceApp, sourceRanges(item.sourceApp, phrase, apps));
    const dot = document.createElement('span');
    dot.className = 'row-dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.textContent = ' · ';
    const comma = document.createElement('span');
    comma.className = 'sr-only';
    comma.textContent = '، ';
    meta.append(source, dot, comma);
  }
  const time = document.createElement('span');
  time.className = 'row-time';
  time.textContent = timeAgo(item.createdAt);
  meta.append(time);
  return meta;
}

function buildRow(item, index, phrase = '', apps = []) {
  const row = document.createElement('div');
  row.className = 'row';
  row.id = `raff-option-${index + 1}`;
  row.dataset.id = item.id;
  row.dataset.type = item.type;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', String(item.id === selectedId));
  if (index < QUICK_SLOTS) row.setAttribute('aria-keyshortcuts', `Meta+${index + 1}`);
  // Counted in the whole list, as ⌘1–9 and the announced count are — not
  // within its day panel, which is a group of the listbox.
  row.setAttribute('aria-posinset', String(index + 1));
  row.setAttribute('aria-setsize', String(visible.length));
  if (item.id === selectedId) row.classList.add('selected');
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
    pinned.textContent = 'مثبّت، ';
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
  pinBtn.title = item.isPinned ? 'إلغاء تثبيت العنصر' : 'تثبيت العنصر';
  // A toggle: one name, its state in aria-pressed (ت٤٠). The tooltip may say
  // what a click will do; the accessible name must not flip with the state.
  pinBtn.setAttribute('aria-label', 'تثبيت العنصر');
  pinBtn.setAttribute('aria-pressed', String(item.isPinned));
  pinBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePinItem(item.id, { restoreFocus: document.activeElement === pinBtn });
  });

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.tabIndex = -1;
  deleteBtn.className = 'row-action delete-btn';
  deleteBtn.title = 'حذف العنصر';
  deleteBtn.setAttribute('aria-label', 'حذف العنصر');
  deleteBtn.replaceChildren(createIcon(TRASH));
  deleteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteItem(item.id, { restoreFocus: document.activeElement === deleteBtn });
  });
  actions.append(pinBtn, deleteBtn);

  // Only where the pinned items stand as a group they arranged. In the default
  // list they are a panel of their own; arranging happens in «مثبّت».
  if (item.isPinned && filter === 'pinned') {
    // Four actions float over the row's end here, not two: reserve their room.
    row.classList.add('has-reorder');
    const shelf = pinnedShelfIds();
    const at = shelf.indexOf(item.id);
    actions.prepend(
      moveButton(item.id, -1, MOVE_UP, 'move-up', 'نقل لأعلى', at <= 0),
      moveButton(item.id, 1, MOVE_DOWN, 'move-down', 'نقل لأسفل', at < 0 || at >= shelf.length - 1)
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

/** The Images filter draws pictures as cards in a grid of three (Figma Item
 *  Card 35:301): the picture, then its time and kind. The same row in every
 *  other respect — selection, click, ⌘1–9, the accessible list. No buttons
 *  on a card; its actions are the keyboard's and the preview's. */
function isGrid() {
  return filter === 'image';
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
    pinned.textContent = 'مثبّت، ';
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
    source.textContent = `، من ${item.sourceApp}`;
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

/** The designed type filters, backed by the item's own kind + pin flag. */
/** The pinned shelf in the order the user arranged it — the whole shelf, not
 *  whatever a search has narrowed the view to, because that is what the
 *  backend checks the reorder against. */
function pinnedShelfIds() {
  return [...state.pinned]
    .sort((a, b) => pinnedRank(a) - pinnedRank(b))
    .map((item) => item.id);
}

const pinnedRank = (item) => item.pinnedOrder ?? Number.MAX_SAFE_INTEGER;

function moveButton(id, delta, icon, className, label, disabled) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `row-action ${className}`;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.disabled = disabled;
  button.replaceChildren(createIcon(icon));
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    movePinned(id, delta);
  });
  return button;
}

/**
 * Moves one pinned row and persists the whole resulting order.
 *
 * The backend takes the complete shelf and refuses anything that is not
 * exactly it, so the swap happens in the full arrangement rather than in the
 * rows currently on screen — a narrowed search must not be able to send a
 * shorter shelf.
 */
function movePinned(id, delta) {
  const ids = pinnedShelfIds();
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return;
  [ids[from], ids[to]] = [ids[to], ids[from]];

  // Painted before the round trip, like every other row action here; the
  // authoritative refresh below is what settles it.
  ids.forEach((pinnedId, order) => {
    const item = state.pinned.find((candidate) => candidate.id === pinnedId);
    if (item) item.pinnedOrder = order;
  });
  render();
  // Where it went, in words: the keys move it with the focus in search.
  announce(`نُقل إلى الموضع ${formatNumber(to + 1)} من ${formatNumber(ids.length)}`);

  enqueueMutation(async () => {
    try {
      await api.reorderPinned(ids);
      await refresh();
    } catch (err) {
      await refresh();
      // Through the one lane: drawn over a delete's receipt it would clear
      // the receipt's timer and leave that delete pending (audit 010).
      deliverFeedback(errorMessage(err), { duration: PIN_TOAST_MS, kind: 'error' });
    }
  });
}

/** ⌥↑ and ⌥↓ move the selected pinned item, where the shelf is arranged:
 *  the keys' way to what the move buttons do on hover. */
function canReorderByKeys() {
  if (filter !== 'pinned' || !selectedId) return false;
  return Boolean(visible.find((item) => item.id === selectedId)?.isPinned);
}

function matchesFilter(item) {
  switch (filter) {
    case 'text':
      return item.type === 'text' || item.type === 'code';
    case 'link':
      return item.type === 'link';
    case 'image':
      return item.type === 'image';
    case 'pinned':
      return item.isPinned;
    default:
      return true;
  }
}

function renderList() {
  resetThumbRequests();
  if (phase === 'loading') {
    listEl.setAttribute('aria-busy', 'true');
    setListStructure(false);
    listEl.replaceChildren(loadingView());
    visible = [];
    syncActiveOption();
    syncChrome();
    return;
  }
  listEl.setAttribute('aria-busy', 'false');
  if (phase === 'error') {
    setListStructure(false);
    listEl.replaceChildren(failureView());
    visible = [];
    syncActiveOption();
    syncChrome();
    return;
  }

  // One timeline, newest first, with pinned items marked in place — now in
  // day panels «اليوم» «أمس» «أقدم» (report §7.1). ⌘1 stays the newest copy.
  // The مثبّت segment is how you isolate the pinned, in the order you gave.
  const all = [...state.pinned, ...state.history].sort((a, b) => b.createdAt - a.createdAt);
  const deepIds = deepMatches.query === query ? deepMatches.ids : null;
  visible = filterItems(all, query, deepIds).filter(matchesFilter);
  if (filter === 'pinned') {
    // The one view where the pinned items stand as a group: theirs to order.
    visible = [...visible].sort((a, b) => pinnedRank(a) - pinnedRank(b));
  }

  const selectionIsVisible = visible.some((item) => item.id === selectedId);
  if (query && !selectionIsVisible) {
    // Search is a choose-from-results mode: its documented Enter action needs
    // one active result. Outside search, `null` is an intentional idle state
    // whose footer offers only Search and Settings.
    selectedId = visible[0]?.id ?? null;
  } else if (selectedId !== null && !selectionIsVisible) {
    selectedId = null;
  }

  listEl.replaceChildren();
  listEl.classList.toggle('is-grid', isGrid() && visible.length > 0);
  syncChrome();

  if (visible.length === 0) {
    setListStructure(false);
    syncActiveOption();
    if (query.trim()) {
      // A search glass (Figma 40:1823); the shelf illustration belongs
      // exclusively to a genuinely empty collection. It names what was
      // searched, isolated, and teaches the two narrowing words.
      const asked = query.trim();
      const shown = asked.length > 40 ? `${asked.slice(0, 40)}…` : asked;
      listEl.append(
        stateView(
          SEARCH,
          `لا نتائج تطابق «\u2068${shown}\u2069»`,
          'جرّب كلمة أخرى، أو «من:» واسم التطبيق، أو «اليوم» أو «أمس».',
          'is-no-results'
        )
      );
    } else if (filter !== 'all') {
      listEl.append(
        stateView(SEARCH, 'لا نتائج', 'لا شيء في هذا التصنيف. اختر «الكل» لترى كل ما نسخته.', 'is-no-results')
      );
    } else if (state.unreadableLayer) {
      // The list is empty because a layer did not parse, not because nothing
      // was ever saved. Saying «سجلّك فارغ» here would report the user's clips
      // as gone, which is the opposite of what happened.
      listEl.append(
        stateView(
          ALERT,
          'تعذّرت قراءة سجلّك',
          'محتواك لم يُفقد، واحتفظ رفّ بنسخة منه جانبًا. ما تنسخه من الآن يُحفظ كالمعتاد.',
          'is-unreadable'
        )
      );
    } else if (captureStatus()?.blocking) {
      // Empty AND not saving: «سيظهر هنا فورًا» would be a promise رفّ is not
      // keeping right now. The strip above names the cause; the way back is
      // here as well, under the word with no shadda.
      const { action } = captureStatus();
      listEl.append(
        stateView(
          BRAND_OFF,
          'سجلّك فارغ',
          'الالتقاط لا يعمل الآن، فلن يظهر هنا ما تنسخه حتى يعود.',
          '',
          action && { label: action.stateLabel ?? action.label, run: action.run }
        )
      );
    } else {
      // Genuinely nothing saved yet — never shown for a failed fetch. «الرفّ»
      // names one of the racks now, so the history is «سجلّك» (report §7.4).
      listEl.append(
        stateView(BRAND, 'سجلّك فارغ', 'انسخ أي نص أو رابط أو صورة، وسيظهر هنا فورًا.')
      );
    }
    return;
  }

  setListStructure(true);
  const { text: phrase, sources: apps } = parseQuery(query);
  const fragment = document.createDocumentFragment();
  // The «مثبّت» filter is arranged, not dated, and the images grid would
  // lose its three columns to a heading: neither has day panels.
  const panels = !isGrid() && filter !== 'pinned';
  let panel = null;
  let panelKey = null;
  visible.forEach((item, index) => {
    const row = buildRow(item, index, phrase, apps);
    if (!panels) {
      fragment.append(row);
      return;
    }
    const key = dayBucket(item.createdAt);
    if (key !== panelKey) {
      panelKey = key;
      panel = dayPanel(key);
      fragment.append(panel);
    }
    panel.append(row);
  });
  if (query.trim()) {
    // For the eye: where the results end. A listbox owns options, so it is
    // hidden from the accessibility tree; the count is announced instead.
    const end = document.createElement('div');
    end.className = 'results-end';
    end.setAttribute('aria-hidden', 'true');
    // Isolated: a Latin query must not reorder the Arabic around it.
    end.textContent = `نهاية نتائج البحث عن «\u2068${query.trim()}\u2069»`;
    fragment.append(end);
  }
  listEl.append(fragment);
  syncActiveOption();
  scrollSelectedIntoView();
}

const PANEL_NAMES = Object.freeze({ today: 'اليوم', yesterday: 'أمس', older: 'أقدم' });

/** A day panel: a 1px line with its name at the start, and its options in a
 *  group named by it. */
function dayPanel(key) {
  const group = document.createElement('div');
  group.className = 'day-group';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', `raff-panel-${key}`);
  const head = document.createElement('div');
  head.className = 'day-head';
  head.id = `raff-panel-${key}`;
  // The group is named by it; read on its own it would be read twice.
  head.setAttribute('aria-hidden', 'true');
  head.textContent = PANEL_NAMES[key];
  group.append(head);
  return group;
}

// ─── Capture status (Figma Panel Status Strip 283:402) ────────────────────

/**
 * What the panel says when رفّ is not saving, or null when it is. Same order,
 * tone and wording as the menu bar and Settings: a capture loop that died
 * outranks capture the user turned off, which outranks a pause.
 * `blocking` is false for «skip the next copy» — everything after it saves.
 */
function captureStatus() {
  if (state.captureAlive === false) {
    return {
      tone: 'danger',
      icon: ALERT,
      text: 'توقّف الالتقاط — لا يُحفظ ما تنسخه',
      action: { label: 'إعادة تشغيل رفّ', run: () => api.restartApp() },
      blocking: true,
    };
  }
  if (state.unreadableSettings) {
    // The defaults stand in for settings.json, the exclusions list among them,
    // so capture waits for the user to look before it comes back. Review comes
    // first: «تفعيل» here would skip past the very list that was lost.
    return {
      tone: 'danger',
      icon: ALERT,
      text: 'تعذّرت قراءة الإعدادات — الالتقاط معطّل حتى تراجعها',
      action: { label: 'مراجعة', run: () => api.openSettings() },
      blocking: true,
    };
  }
  if (state.settings && state.settings.captureEnabled === false) {
    return {
      tone: 'info',
      icon: CAPTURE_OFF,
      text: 'الالتقاط معطّل — لا يُحفظ ما تنسخه',
      action: { label: 'تفعيل', stateLabel: 'تفعيل الالتقاط', run: enableCapture },
      blocking: true,
    };
  }
  // macOS asks before every read of the clipboard, or refuses it (phase 4):
  // nothing is saved. After capture turned off, before a pause (ت٩٥), in the
  // words of results/phase-4.md; Settings says where to allow it.
  if (state.pastePermissionNeeded) {
    return {
      tone: 'warning',
      icon: ALERT,
      text: 'يحتاج رفّ إذن اللصق — لا يُحفظ ما تنسخه',
      action: { label: 'فتح الإعدادات', run: () => api.openSettings() },
      blocking: true,
    };
  }
  const pause = state.capturePause;
  if (pause && pause.kind && pause.kind !== 'off') {
    const text =
      pause.kind === 'skipNext'
        ? 'سيتجاهل رفّ النسخة التالية'
        : pause.kind === 'timed'
          ? pause.minutesLeft
            ? `الالتقاط موقوف — يُستأنف بعد ${formatNumber(pause.minutesLeft)} د`
            : 'الالتقاط موقوف مؤقتًا'
          : 'الالتقاط موقوف حتى إعادة التشغيل';
    return {
      tone: 'warning',
      icon: PAUSE,
      text,
      action: { label: 'استئناف', run: () => api.resumeCapture().then(() => refresh()) },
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
  const accel = state.settings?.hotkey;
  const refusal = accel ? hotkeyRefusal(accel) : null;
  if (!refusal) return null;
  const keys = `\u2066${hotkeyDisplay(accel)}\u2069`;
  return {
    tone: 'warning',
    icon: KEYBOARD,
    text:
      refusal === 'shared'
        ? `اختصار رفّ ${keys} يأخذ هذا الأمر من ${SYSTEM_HOTKEYS.has(accel) ? 'macOS' : 'كل التطبيقات'}`
        : `اختصار رفّ ${keys} يأخذ حرفًا من كل كتابة`,
    action: { label: 'تغيير', run: () => api.openSettings() },
    blocking: false,
  };
}

function enableCapture() {
  if (!state.settings) return Promise.resolve();
  return api
    .updateSettings({ captureEnabled: true })
    .then(() => refresh())
    .catch((err) => showToast(errorMessage(err), PIN_TOAST_MS, 'error'));
}

let shownStripText = null;

function renderCaptureStrip() {
  if (!captureStripEl) return;
  const status = phase === 'ready' ? (captureStatus() ?? hotkeyStatus()) : null;
  if (!status) {
    captureStripEl.hidden = true;
    shownStripText = null;
    return;
  }
  // render() runs on every keystroke: touch the strip, and say it, only when
  // what it says changes. It is not a live region itself — one that appears
  // with its words in it is not reliably read — so its words go through the
  // permanent regions: alert when رفّ stopped, status otherwise.
  if (status.text === shownStripText && !captureStripEl.hidden) return;
  captureStripEl.hidden = false;
  captureStripEl.dataset.tone = status.tone;
  // Said only to a panel on screen: a hidden one is still laid out. Until it
  // is said, it counts as not shown, so the first render on screen says it.
  if (isShown) {
    shownStripText = status.text;
    announce(status.text, {
      urgent: status.tone === 'danger',
      stillWanted: () => shownStripText === status.text,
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

/** Footer copy and the clear button follow the current view state. */
function syncChrome() {
  searchClearEl.hidden = query.length === 0;
  syncShortcutBar();
}

function shortcutHint(keys, label) {
  const hint = document.createElement('span');
  hint.className = 'shortcut-hint';
  const keycap = document.createElement('kbd');
  // Keys as printed on them, in Latin, isolated: «⌘1–9» never reads «1–9⌘».
  keycap.dir = 'ltr';
  keycap.textContent = keys;
  const text = document.createElement('span');
  text.className = 'shortcut-label';
  text.textContent = label;
  hint.append(keycap, text);
  return hint;
}

/** The row control holding focus, as what to find again after a rebuild:
 * its row and its classes. `null` when focus is anywhere else. */
function heldListFocus() {
  const el = document.activeElement;
  if (!el || el === searchEl || !listEl.contains(el)) return null;
  return {
    id: el.closest('.row[data-id]')?.dataset.id ?? null,
    // What the control is, not its state: `is-pinned` flips with the pin.
    classes: [...el.classList].filter((name) => !name.startsWith('is-')),
    // A state view's own button (retry, enable capture) has an id.
    elementId: el.id || null,
  };
}

/** At the end of the shelf a move button turns off; its opposite does not. */
const OPPOSITE_MOVE = { 'move-up': 'move-down', 'move-down': 'move-up' };

/** Puts focus back on the same control of the same row — or on search, when
 * that row is gone or the control can no longer be pressed. Left alone when
 * something else has focus by now. */
function restoreListFocus(held) {
  if (!held || (document.activeElement && document.activeElement !== document.body)) return;
  const byId = held.elementId && document.getElementById(held.elementId);
  if (byId && listEl.contains(byId) && !byId.disabled) {
    byId.focus({ preventScroll: true });
    return;
  }
  const row = [...listEl.querySelectorAll('.row[data-id]')].find((r) => r.dataset.id === held.id);
  const find = (classes) =>
    row &&
    classes.length > 0 &&
    [...row.querySelectorAll('button, [tabindex]')].find((el) =>
      classes.every((name) => el.classList.contains(name))
    );
  let target = find(held.classes);
  const move = held.classes.find((name) => OPPOSITE_MOVE[name]);
  if (target?.disabled && move) {
    target = find(held.classes.map((name) => OPPOSITE_MOVE[name] ?? name));
  }
  if (target && !target.disabled) target.focus({ preventScroll: true });
  else searchEl.focus({ preventScroll: true });
}

/** Contextual keyboard legend. It advertises only actions that can run in the
 * current state, and uses the selected item's real pin state for the label. */
function syncShortcutBar() {
  const selected = visible.find((item) => item.id === selectedId) ?? null;
  const independentFocus = isIndependentControl(document.activeElement);
  let actions;

  if (query) {
    actions = selected && !independentFocus
      ? [
          ['↑↓', 'تنقّل'],
          ['↵', 'اختيار'],
          ['⌘C', 'نسخ'],
          ['⌥P', selected.isPinned ? 'إلغاء التثبيت' : 'تثبيت'],
          // Shown last, kept first: the way out of a search (`fitLegend`).
          ['Esc', 'مسح البحث', -1],
        ]
      : [['Esc', 'مسح البحث']];
  } else if (selected) {
    actions = [
      ...(!independentFocus ? [['↵', 'لصق']] : []),
      ...(!independentFocus ? [['⌘C', 'نسخ']] : []),
      ['⌥P', selected.isPinned ? 'إلغاء التثبيت' : 'تثبيت'],
      ['⌘⌫', 'حذف'],
      ...(canReorderByKeys() ? [['⌥↑↓', 'نقل']] : []),
    ];
  } else {
    actions = [
      ...(visible.length > 0 ? [['⌘1–9', 'لصق سريع']] : []),
      ['⌘F', 'بحث'],
      ['⌘,', 'الإعدادات'],
    ];
  }

  // Number-only chips have no room for the shortcut that puts a row on them:
  // the legend says it first instead.
  const putHint = selected && !independentFocus ? compactPutHint() : null;
  if (putHint) actions.unshift([...putHint, -2]);

  // Each hint's rank is its place, unless it names another: the order they
  // are left out in when the chips leave no room (`fitLegend`).
  footerHintEl.replaceChildren(
    ...actions.map(([keys, label, rank], index) => {
      const hint = shortcutHint(keys, label);
      hint.dataset.rank = String(rank ?? index);
      return hint;
    })
  );
  footerHintEl.hidden = false;
  renderRackRail();
  fitLegend();
}

/** The legend shares the footer with the chips. A hint that no longer fits
 *  is left out whole, the least needed first — by rank — down to none: never
 *  half a hint (phase 7's warning). The chips carry their own shortcuts in
 *  their tooltips and names. */
function fitLegend() {
  const hints = [...footerHintEl.children];
  for (const hint of hints) hint.hidden = false;
  const byNeed = [...hints].sort((a, b) => Number(b.dataset.rank) - Number(a.dataset.rank));
  for (const hint of byNeed) {
    if (footerHintEl.scrollWidth <= footerHintEl.clientWidth) break;
    hint.hidden = true;
  }
}

// Measured with the fallback face, the legend may fit where Almarai and
// Inter do not: measured again once they are in.
document.fonts?.ready?.then(() => fitLegend()).catch(() => {});

// ─── «الرفوف في الذيل» (phase 12) ──────────────────────────────────────────
//
// Sultan chose shape B in the usability tasks (phase 1): the racks at the
// panel's foot. Then he drew them as folders, each with what it holds on a
// sheet standing out of it, and asked for them smaller (2026-12-02): a band
// above the footer, one folder per rack, and a click pastes from it. What
// phase 1 showed was not found: putting a history row on a rack. So with a
// row selected, the folders turn teal and each shows the shortcut that puts
// the row there (ت١١٢), and that shortcut, pressed in the panel, does.
//
// The engine is phase 11's. Rust registers the racks' shortcuts, takes them
// first, and says so with `raff://rack-shortcut` while the panel is up
// (`hud.rs`: `{ kind: 'copy' | 'paste', n }`, and no key sent); a shortcut
// Rust did not register reaches the panel's own keydown. The paste itself
// goes through `api.pasteFromRack` (`paste_from_rack` in rack_session.rs).

/** More than this, and the folders show their numbers only. */
const RACK_CHIPS_WITH_TEXT = 3;
/** What of a rack's content a name or a tooltip carries. */
const RACK_NAME_CHARS = 80;
/** What a sheet shows, cut in the text and not by the eye: a Latin run in an
 *  Arabic line is cut by the eye at its start («…7519» for «SA03 8000…7519»),
 *  so the words are cut here, at their end, and the ellipsis is a guard. */
const RACK_SHEET_CHARS = 18;
const RACK_SHEET_CHARS_COMPACT = 8;
const RACK_GLINT_MS = 700;

/** A rack's shortcuts, as `storage.rs` defaults them where none is saved. */
function rackShortcuts(n) {
  const saved = state.settings?.racks?.shortcuts?.[n - 1];
  return {
    copy: saved?.copy ?? `ctrl+alt+shift+${n}`,
    paste: saved?.paste ?? `ctrl+alt+${n}`,
  };
}

/** The racks to draw: none while they are off or unknown. */
function racksInUse() {
  return racks?.enabled ? racks.racks.filter((rack) => Number.isInteger(rack?.n)) : [];
}

const rackName = (n) => `الرفّ ${formatNumber(n)}`;
const clipText = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const isolate = (keys) => `⁦${keys}⁩`;

/** What a chip says of what a rack holds: a link by its domain, as its row
 *  says it; anything else by its first words, on one line. */
function rackPreview(item) {
  // His drawing's words on an empty folder: what to do with it.
  if (!item) return { text: 'اسحب عنصرًا هنا', dir: null };
  const link = item.type === 'link' ? linkParts(item.text) : null;
  if (link) return { text: link.host.replace(/^www\./iu, ''), dir: 'ltr' };
  const text = String(item.text ?? '').replace(/\s+/gu, ' ').trim();
  // A picture's text is its size, as Rust writes it («صورة 1440×900»);
  // one without says what it is all the same.
  if (!text && item.type === 'image') return { text: 'صورة', dir: 'auto' };
  return { text, dir: 'auto' };
}

/** Why nothing is copied onto a rack from the apps now, if something stops
 *  it (ت١٠٧): putting a row from history and pasting still work. */
function rackCopyStop() {
  if (state.unreadableSettings || state.settings?.captureEnabled === false) return 'off';
  if (state.pastePermissionNeeded) return 'permission';
  const kind = state.capturePause?.kind;
  if (kind === 'timed' || kind === 'untilRestart') return 'paused';
  return null;
}

const RACK_COPY_STOPS = Object.freeze({
  off: 'الالتقاط معطّل، فلا يُنسخ إليه شيء من التطبيقات.',
  paused: 'الالتقاط موقوف، فلا يُنسخ إليه شيء من التطبيقات.',
  // Not «لرفّ» here: beside a rack's chip the app's name reads as the rack.
  permission: 'لا يسمح macOS بقراءة ما تنسخه، فلا يُنسخ إليه شيء من التطبيقات.',
});

const ARIA_MODIFIERS = Object.freeze({
  ctrl: 'Control',
  control: 'Control',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  super: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  meta: 'Meta',
});

/** An accelerator as `aria-keyshortcuts` names it: «ctrl+alt+1» → «Control+Alt+1». */
function ariaKeys(accel) {
  const parts = String(accel).split('+').map((part) => part.trim()).filter(Boolean);
  const key = parts.pop() ?? '';
  const mods = parts.map((part) => ARIA_MODIFIERS[part.toLowerCase()]).filter(Boolean);
  const name = key.toLowerCase() === 'space' ? 'Space' : key.toUpperCase();
  return [...mods, name].join('+');
}

/** The key's place (`code`) a racks' accelerator names: the racks take only
 *  what the recorder writes — a letter, a digit, F1–F24 or Space (phase 9). */
function acceleratorCode(key) {
  if (/^[0-9]$/u.test(key)) return `Digit${key}`;
  if (/^[a-z]$/u.test(key)) return `Key${key.toUpperCase()}`;
  if (/^f([1-9]|1[0-9]|2[0-4])$/u.test(key)) return key.toUpperCase();
  if (key === 'space') return 'Space';
  return null;
}

/** Whether `e` is exactly `accel`, by the key's place, as Rust registers it. */
function matchesAccelerator(e, accel) {
  const parts = String(accel).toLowerCase().split('+').map((part) => part.trim()).filter(Boolean);
  const code = acceleratorCode(parts.pop() ?? '');
  if (!code || e.code !== code) return false;
  const has = (...names) => parts.some((part) => names.includes(part));
  return (
    e.ctrlKey === has('ctrl', 'control') &&
    e.altKey === has('alt', 'option') &&
    e.shiftKey === has('shift') &&
    e.metaKey === has('super', 'cmd', 'command', 'meta')
  );
}

/** The rack shortcut `e` is, if any: `{ action: 'copy' | 'paste', n }`. */
function rackKeyFor(e) {
  if (e.isComposing) return null;
  for (const { n } of racksInUse()) {
    const keys = rackShortcuts(n);
    if (matchesAccelerator(e, keys.copy)) return { action: 'copy', n };
    if (matchesAccelerator(e, keys.paste)) return { action: 'paste', n };
  }
  return null;
}

/** The legend's «⌃⌥⇧1–5 إلى رفّ» for number-only chips, when the racks'
 *  copy shortcuts are one family over their digits; otherwise each chip's
 *  tooltip carries its own. */
function compactPutHint() {
  const list = racksInUse();
  if (list.length <= RACK_CHIPS_WITH_TEXT) return null;
  const copies = list.map(({ n }) => rackShortcuts(n).copy);
  const family = copies[0].replace(/\+[^+]*$/u, '');
  const oneFamily = copies.every((accel, i) => accel === `${family}+${list[i].n}`);
  if (!oneFamily) return null;
  return [`${hotkeyDisplay(`${family}+${list[0].n}`)}–${list.at(-1).n}`, 'إلى رفّ'];
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/**
 * A rack as a folder (Sultan's drawing, 2026-12-02): the sheet standing out
 * of it holds the start of what is on the rack; the folder's front carries
 * the kind, the rack's name and its key. Drawn flat, in tone and a 1px line.
 */
function buildRackChip(n) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'rack-chip';
  chip.dataset.n = String(n);
  const sheet = document.createElement('span');
  sheet.className = 'rack-sheet';
  sheet.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.className = 'rack-text';
  sheet.append(text);
  const front = document.createElement('span');
  front.className = 'rack-front';
  front.setAttribute('aria-hidden', 'true');
  const kind = document.createElement('span');
  kind.className = 'rack-kind';
  const label = document.createElement('span');
  label.className = 'rack-name';
  const key = document.createElement('kbd');
  key.className = 'rack-key';
  key.dir = 'ltr';
  // The kind of rack, when it is not a plain one (المرحلة ١٣).
  const tag = document.createElement('span');
  tag.className = 'rack-tag';
  tag.hidden = true;
  front.append(kind, label, tag, key);
  // The name the screen reader says: what a click does, the rack, and what
  // it holds — what the folder shows in pieces, in one sentence.
  const name = document.createElement('span');
  name.className = 'sr-only';
  chip.append(sheet, front, name);
  return chip;
}

/** The kind's icon on the folder's front; an empty rack's is a plus, drawn
 *  in CSS (`.rack-kind.is-empty`), and a locked rack's a lock: what is in it
 *  is not told, not even its type (المرحلة ١٣ب). Replaced only when it
 *  changes. */
function setRackKind(el, item, locked = false) {
  const kind = item ? (locked ? { asset: LOCK } : contentTypeIcon(item.type)) : null;
  const want = kind ? kind.asset : 'empty';
  if (el.dataset.kind === want) return;
  el.dataset.kind = want;
  el.classList.toggle('is-empty', !kind);
  el.replaceChildren(...(kind ? [createIcon(kind.asset)] : []));
}

/** What a rack's kind says of it: its face, its name and its tooltip. A queue
 *  carries its count; a temporary rack its word (المرحلة ١٣). */
function rackKindWords({ kind, queued }, compact) {
  if (kind === 'queue') {
    const count = Number.isInteger(queued) && queued > 0 ? formatNumber(queued) : '';
    return {
      face: compact ? count : `طابور${count ? ` ${count}` : ''}`,
      said: count ? `طابور فيه ${count}` : 'طابور',
    };
  }
  if (kind === 'temporary') return { face: compact ? '' : 'مؤقت', said: 'مؤقت' };
  if (kind === 'locked') return { face: compact ? '' : 'مقفل', said: 'رفّ مقفل' };
  return null;
}

/** A locked rack that cannot open here (المرحلة ١٣ب): why, in its words.
 *  Decided by Rust without the Secure Enclave (`sealState`). */
const LOCKED_AWAY = Object.freeze({
  otherDevice: 'قُفل هذا الرفّ على جهاز آخر، فلا يُفتح هنا.',
  damaged: 'تلف ما على هذا الرفّ المقفل، فلا يُفتح.',
});

function fillRackChip(chip, rack, { target, compact, stop }) {
  const { n, item } = rack;
  const kindWords = rackKindWords(rack, compact);
  const tag = chip.querySelector('.rack-tag');
  setText(tag, kindWords?.face ?? '');
  tag.hidden = !kindWords?.face;
  const named = kindWords ? rackKindWords(rack, false) : null;
  const keys = rackShortcuts(n);
  const copyKeys = hotkeyDisplay(keys.copy);
  const pasteKeys = hotkeyDisplay(keys.paste);
  const preview = rackPreview(item);
  // A locked rack: «••••» on its sheet and in its tooltip, and to a screen
  // reader «رفّ مقفل» — never a character of what it holds.
  const locked = rack.kind === 'locked' && Boolean(item);
  // Only what Rust knows is said: «unchecked» (this Mac's id did not read)
  // is not «another Mac».
  const away = locked ? (LOCKED_AWAY[rack.sealState] ?? null) : null;
  const held = item && !locked ? clipText(preview.text, RACK_NAME_CHARS) : '';
  const note = !item && stop ? RACK_COPY_STOPS[stop] : null;

  chip.classList.toggle('is-empty', !item);
  chip.classList.toggle('is-target', target);
  chip.classList.toggle('is-away', Boolean(away));
  // A kind's word on the front leaves room for the number alone, and no
  // icon (RA-004): the whole name is in the tooltip and the said name.
  chip.classList.toggle('has-tag', Boolean(kindWords?.face));
  setRackKind(chip.querySelector('.rack-kind'), item, locked);
  // Many racks: their numbers only on the front, the rest in the name.
  setText(chip.querySelector('.rack-name'), compact || kindWords?.face ? formatNumber(n) : rackName(n));
  // The key that does what can be done now (ت١١٢): with a row selected, the
  // one that puts it here; else a full rack's paste, an empty rack's copy.
  setText(chip.querySelector('.rack-key'), target || !item ? copyKeys : pasteKeys);
  const textEl = chip.querySelector('.rack-text');
  setText(textEl, item ? clipText(preview.text, compact ? RACK_SHEET_CHARS_COMPACT : RACK_SHEET_CHARS) : preview.text);
  if (preview.dir) textEl.dir = preview.dir;
  else textEl.removeAttribute('dir');
  // With a row selected, the name says what its shortcut does too: the
  // tooltip that says it is not reliably read.
  const putLine = target ? `. ${item ? 'ضع المحدَّد مكانه' : 'ضع المحدَّد عليه'} بـ ${copyKeys}` : '';
  setText(
    chip.querySelector('.sr-only'),
    (locked
      ? `${rackName(n)}، ${named.said}${away ? `. ${away}` : '، الصق منه'}`
      : named
        ? `${rackName(n)}، ${named.said}، ${item ? `الصق: ${held}` : `فارغ${note ? `. ${note}` : ''}`}`
        : item
          ? `الصق من ${rackName(n)}: ${held}`
          : `${rackName(n)} فارغ${note ? `. ${note}` : ''}`) + putLine
  );
  chip.setAttribute('aria-keyshortcuts', ariaKeys(keys.paste));

  const lines = [item ? `${rackName(n)}: ${locked ? preview.text : held}` : `${rackName(n)} فارغ`];
  if (named) lines.push(named.said);
  if (away) lines.push(away);
  if (note) lines.push(note);
  if (item) lines.push(`الصق: ${pasteKeys}`);
  if (target) lines.push(`${item ? 'ضع المحدَّد مكانه' : 'ضع المحدَّد عليه'}: ${copyKeys}`);
  else if (!item) lines.push(`${note ? 'ضع عليه صفًّا من السجل' : 'انسخ إليه'}: ${copyKeys}`);
  if (!item && !target) lines.push('أو اسحب إليه عنصرًا من السجل');
  const title = lines.join('\n');
  if (chip.title !== title) chip.title = title;
}

/** Accessibility is needed to paste from a rack (ت١١١), not to put a row on
 *  one: a sign at the rail, which leads to it. */
function buildRackAccessSign() {
  const sign = document.createElement('button');
  sign.type = 'button';
  sign.className = 'rack-access';
  const label = 'اللصق من الرفوف يحتاج إذن تسهيل الوصول';
  sign.setAttribute('aria-label', label);
  sign.title = `${label}\nانقر لمنحه`;
  sign.append(createIcon(ALERT));
  return sign;
}

function grantAccessibility() {
  api.requestAccessibility().catch(() => {});
  api.openAccessibilitySettings().catch(() => {});
}

/**
 * Draws the chips from `racks` and the selection. Called with the legend —
 * on every render, selection move and focus change — so the chips are
 * updated in place: a chip holding focus is never replaced under it.
 */
function renderRackRail() {
  if (!rackRailEl) return;
  const list = phase === 'ready' ? racksInUse() : [];
  const shown = list.length > 0;
  rackRailEl.hidden = !shown;
  if (rackShelfEl) rackShelfEl.hidden = !shown;
  // The toasts rise above the band while it is there.
  panelEl.classList.toggle('has-racks', shown);
  if (!shown) {
    if (rackRailEl.firstChild) rackRailEl.replaceChildren();
    return;
  }
  const compact = list.length > RACK_CHIPS_WITH_TEXT;
  rackRailEl.classList.toggle('is-compact', compact);
  const stop = rackCopyStop();
  if (stop) rackRailEl.dataset.capture = stop;
  else delete rackRailEl.dataset.capture;

  let sign = rackRailEl.querySelector('.rack-access');
  const needsAccess = state.axTrusted === false;
  if (needsAccess && !sign) {
    sign = buildRackAccessSign();
    rackRailEl.prepend(sign);
  }
  if (sign) sign.hidden = !needsAccess;

  const target = Boolean(selectedId) && visible.some((item) => item.id === selectedId);
  const chips = new Map([...rackRailEl.querySelectorAll('.rack-chip')].map((el) => [Number(el.dataset.n), el]));
  for (const [n, el] of chips) {
    if (!list.some((rack) => rack.n === n)) el.remove();
  }
  let after = sign;
  for (const rack of list) {
    let chip = chips.get(rack.n);
    if (!chip) chip = buildRackChip(rack.n);
    // In order, after the sign: a raised count adds chips at the end.
    if ((after ? after.nextElementSibling : rackRailEl.firstElementChild) !== chip) {
      if (after) after.after(chip);
      else rackRailEl.prepend(chip);
    }
    fillRackChip(chip, rack, { target, compact, stop });
    after = chip;
  }
}

/** The chip a put reached, lit for a moment. A second glint restarts the
 *  first, its whole length. */
const glintTimers = new Map();
function glintRack(n) {
  const chip = rackRailEl?.querySelector(`.rack-chip[data-n="${n}"]`);
  if (!chip) return;
  clearTimeout(glintTimers.get(n));
  chip.classList.remove('is-glint');
  void chip.offsetWidth;
  chip.classList.add('is-glint');
  glintTimers.set(
    n,
    setTimeout(() => chip.classList.remove('is-glint'), reducedMotion() ? 300 : RACK_GLINT_MS)
  );
}

function emptyRackMessage(n) {
  return `${rackName(n)} فارغ. انسخ إليه بـ ${isolate(hotkeyDisplay(rackShortcuts(n).copy))} من أي تطبيق، أو اسحب إليه عنصرًا من هنا.`;
}

function offerRackAccess() {
  showToast('اللصق من الرفوف يحتاج إذن تسهيل الوصول.', ACCESS_TOAST_MS, 'error', {
    label: 'منح الإذن',
    onClick: grantAccessibility,
  });
}

function rackFailure(err, n) {
  if (String(err) === 'raff/rack-empty') {
    showToast(emptyRackMessage(n), ACCESS_TOAST_MS, 'error');
    // Emptied somewhere the panel did not hear of: show it as it is.
    refresh();
  } else if (String(err) === 'raff/queue-full') {
    // The queue's limit is Rust's (`MAX_QUEUE`, 20); the rack is named here.
    showToast(
      `طابور ${rackName(n)} ممتلئ (${formatNumber(20)} عنصرًا). الصق منه أو أفرغه، ثم أعد المحاولة.`,
      PIN_TOAST_MS,
      'error'
    );
  } else if (String(err) === 'raff/needs-accessibility') {
    offerRackAccess();
  } else if (LOCKED_REFUSALS[String(err)]) {
    // A locked rack that cannot open here (المرحلة ١٣ب): said before the
    // panel moves, with «أفرغ», the one way out.
    showToast(LOCKED_REFUSALS[String(err)](n), ACCESS_TOAST_MS, 'error', {
      label: 'أفرغ',
      onClick: () => {
        api
          .clearRack(n)
          .then(() => refresh())
          .catch((clearErr) => showToast(errorMessage(clearErr), PIN_TOAST_MS, 'error'));
      },
    });
  } else if (String(err) === 'raff/locked-unavailable') {
    showToast('لا يدعم هذا الجهاز الرفّ المقفل، فلم يوضع عليه شيء.', PIN_TOAST_MS, 'error');
  } else if (String(err) === 'raff/lock-failed') {
    showToast(`تعذّر قفل ما وضعته على ${rackName(n)}. أعد المحاولة.`, PIN_TOAST_MS, 'error');
  } else if (RACK_FAILURES_AFTER_HIDING.has(String(err))) {
    // Failed after the panel went: the HUD says it (phase 11). Said here
    // too, it would be said twice — the second time by a hidden panel, and
    // «on the clipboard», which the engine has put back.
    diag('rack-paste:failed-after-hiding', err);
  } else {
    showToast(errorMessage(err), PIN_TOAST_MS, 'error');
  }
}

/** What a paste from a rack fails with once the panel has gone (phase 11);
 *  a locked rack's confirmation, declined or failed, is asked after it too. */
const RACK_FAILURES_AFTER_HIDING = new Set([
  'raff/paste-failed',
  'raff/clipboard-off',
  'raff/locked-cancelled',
  'raff/locked-not-confirmed',
]);

/** A locked rack refused before the panel moves, in words with its name. */
const LOCKED_REFUSALS = Object.freeze({
  'raff/locked-elsewhere': (n) => `قُفل ${rackName(n)} على جهاز آخر، فلا يُفتح هنا.`,
  'raff/locked-damaged': (n) => `تلف ما على ${rackName(n)} المقفل، فلا يُفتح.`,
});

/** «الصق من الرفّ ن»: a chip's click or the paste shortcut, through the
 *  engine. One paste at a time, the history's included (DS-001). */
function pasteFromRack(n, plain) {
  const rack = racksInUse().find((candidate) => candidate.n === n);
  if (!rack || pasting) return;
  if (!rack.item) {
    showToast(emptyRackMessage(n), ACCESS_TOAST_MS, 'error');
    return;
  }
  if (state.axTrusted === false) {
    offerRackAccess();
    return;
  }
  pasting = true;
  Promise.resolve()
    .then(() => api.pasteFromRack(n, plain))
    .finally(() => {
      pasting = false;
    })
    .then((pasted) => {
      // Pasted: Rust hides the panel. `false` (phase 11, `5940967`): no app
      // to paste into — the panel was over رفّ itself, or the app in front
      // changed. Not «on the clipboard»: the engine puts the clipboard back.
      if (pasted === true) return;
      showToast(`لم يُلصق من ${rackName(n)}: لا تطبيق يُلصق فيه الآن.`, ACCESS_TOAST_MS, 'error');
    })
    .catch((err) => rackFailure(err, n));
}

/** «ضع المحدَّد على الرفّ ن» (report §7.1): the copy shortcut with a row
 *  selected. It reads no clipboard, so a pause does not stop it (ت١٠٧). */
function putSelectedOnRack(n) {
  const id = visible.some((item) => item.id === selectedId) ? selectedId : null;
  if (!id) {
    showToast(
      `اختر صفًّا بالأسهم أولًا، ثم اضغط ${isolate(hotkeyDisplay(rackShortcuts(n).copy))} ليوضع على ${rackName(n)}.`,
      ACCESS_TOAST_MS
    );
    return;
  }
  putRowOnRack(n, id);
}

/** Puts row `id` on rack `n` — by its shortcut or by a drop — and says so. */
function putRowOnRack(n, id) {
  api
    .putOnRack(n, id)
    .then(() => {
      showToast(`على ${rackName(n)}`);
      glintRack(n);
    })
    .catch((err) => rackFailure(err, n));
}

// ─── A row dragged onto a folder (Sultan, 2026-12-02: «نعم، السحب») ────────
//
// The way with no shortcut to put a history row on a rack; his drawing wrote
// «اسحب عنصرًا هنا» on the empty one. Drawn with the mouse's own events, in
// this page alone: an HTML drag would write the row onto the system's drag
// pasteboard, for whatever it is dropped on. A press that moves past a few
// points drags; one that does not is the click it always was. While a row is
// dragged it is the selection, so every folder shows itself as a target and
// the key that would do the same. A drop on a folder puts the row there and
// is no click: WebKit sends the release's click to the row it began on.

const ROW_DRAG_START = 6;
/** `{ id, x, y, ghost, over }` from a row's press; `ghost` once it moves. */
let rowDrag = null;
let swallowClick = false;
/** Set when a drag is called off with the button perhaps still down. */
let swallowNextRelease = false;

function startRowDrag(drag) {
  const row = [...listEl.querySelectorAll('.row[data-id]')].find((el) => el.dataset.id === drag.id);
  const item = visible.find((candidate) => candidate.id === drag.id);
  if (!row || !item) return false;
  hoverIntent.cancel();
  if (previewWant?.mode === 'hover') requestPreview(null);
  setSelection(drag.id);
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  // As the row says it: text only, never markup.
  ghost.textContent = clipText(rackPreview(item).text, RACK_NAME_CHARS);
  // Its own direction, so Latin words are cut at their end, not their start.
  ghost.dir = 'auto';
  document.body.append(ghost);
  drag.ghost = ghost;
  panelEl.classList.add('is-dragging-row');
  return true;
}

/** Over the pointer, and inside the panel: a copy cut off by the window's
 *  edge says less than one moved a little to stay whole. */
const GHOST_MARGIN = 8;
function moveRowDrag(drag, e) {
  const { offsetWidth: width, offsetHeight: height } = drag.ghost;
  const most = Math.max(GHOST_MARGIN, window.innerWidth - width - GHOST_MARGIN);
  const left = Math.min(Math.max(e.clientX - width / 2, GHOST_MARGIN), most);
  drag.ghost.style.left = `${Math.round(left)}px`;
  drag.ghost.style.top = `${Math.round(Math.max(e.clientY - height - GHOST_MARGIN, GHOST_MARGIN))}px`;
  const over = e.target?.closest?.('#rack-rail .rack-chip') ?? null;
  if (over === drag.over) return;
  drag.over?.classList.remove('is-drop');
  over?.classList.add('is-drop');
  drag.over = over;
}

function endRowDrag(drag) {
  drag.ghost?.remove();
  drag.over?.classList.remove('is-drop');
  panelEl.classList.remove('is-dragging-row');
}

listEl.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const row = e.target.closest?.('.row[data-id]');
  if (!row || e.target.closest('button') || racksInUse().length === 0) return;
  rowDrag = { id: row.dataset.id, x: e.clientX, y: e.clientY, ghost: null, over: null };
});

window.addEventListener('mousemove', (e) => {
  const drag = rowDrag;
  if (!drag) return;
  // No button down: the release happened where the page could not hear it
  // (another window, a system menu). The press is over, and so is the drag.
  if (e.buttons === 0) {
    cancelRowDrag();
    return;
  }
  if (!drag.ghost) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < ROW_DRAG_START) return;
    if (!startRowDrag(drag)) {
      rowDrag = null;
      return;
    }
  }
  e.preventDefault();
  moveRowDrag(drag, e);
});

/** The click that follows this release is the drag's, wherever it lands. */
function swallowThisClick() {
  swallowClick = true;
  setTimeout(() => {
    swallowClick = false;
  }, 0);
}

// A new press is a press of its own: whatever a called-off drag left to
// swallow was never released here, and must not take this one's click.
window.addEventListener(
  'mousedown',
  () => {
    swallowNextRelease = false;
  },
  true
);

window.addEventListener(
  'mouseup',
  (e) => {
    // Only the button that pressed lets go of the row.
    if (e.button !== 0) return;
    if (swallowNextRelease) {
      swallowNextRelease = false;
      swallowThisClick();
    }
    const drag = rowDrag;
    rowDrag = null;
    if (!drag?.ghost) return;
    const chip = e.target?.closest?.('#rack-rail .rack-chip') ?? drag.over;
    endRowDrag(drag);
    swallowThisClick();
    if (chip) putRowOnRack(Number(chip.dataset.n), drag.id);
  },
  true
);

window.addEventListener(
  'click',
  (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.preventDefault();
    e.stopPropagation();
  },
  true
);

/** Esc, a lost focus, a hidden panel: the drag ends where it was, nothing put. */
function cancelRowDrag() {
  const drag = rowDrag;
  rowDrag = null;
  if (!drag?.ghost) return false;
  endRowDrag(drag);
  // The button may still be down: its release's click is the drag's too,
  // or WebKit hands it to the row and pastes what was just called off.
  swallowNextRelease = true;
  return true;
}
window.addEventListener('blur', cancelRowDrag);

/** A rack's shortcut, from the panel's keys or from Rust. `false` when there
 *  is no such rack in use, and nothing was done. */
function handleRackKey(action, n) {
  if (!racksInUse().some((rack) => rack.n === n)) return false;
  if (action === 'copy') {
    // As the preview's keys: an item previewed by hover is the one meant.
    if (previewWant && previewWant.id !== selectedId) setSelection(previewWant.id);
    putSelectedOnRack(n);
  } else if (action === 'paste') {
    pasteFromRack(n, false);
  }
  return true;
}

if (rackRailEl) {
  // A press on a chip leaves the focus in search, as a row's buttons do.
  rackRailEl.addEventListener('mousedown', (e) => {
    if (e.button === 0 && e.target.closest?.('button')) e.preventDefault();
  });
  rackRailEl.addEventListener('click', (e) => {
    if (e.target.closest?.('.rack-access')) {
      grantAccessibility();
      return;
    }
    const chip = e.target.closest?.('.rack-chip');
    if (chip) pasteFromRack(Number(chip.dataset.n), e.altKey);
  });
}

// A press on the list holds re-renders back until its click has landed.
// WebKit sends `click` only to the element a press began on, and pressing
// the panel is what gives its page the focus: the window's `focus` handler
// refreshed, and a list rebuilt between press and release lost the click —
// nothing was pasted, and the hand settling on the new row opened the hover
// preview instead (2026-10-27). What arrives during the press is drawn
// right after it.
let pressingList = false;
let renderHeld = false;

// A row's own press only: ⌃-click is a right-click on the Mac, and the list's
// scrollbar or a gap between rows has no click to lose.
listEl.addEventListener(
  'mousedown',
  (e) => {
    if (e.button === 0 && !e.ctrlKey && e.target.closest?.('.row[data-id]')) pressingList = true;
  },
  true
);
// A macrotask: WebKit sends the release's `click` in the same turn as the
// `mouseup`, and that click must reach the row it began on first.
window.addEventListener(
  'mouseup',
  () => {
    if (pressingList) setTimeout(endListPress, 0);
  },
  true
);
// A release the page never heard of must not leave the list unpainted under
// what is typed next — Enter would choose from rows no longer meant. Any of
// these says the press is over: a key, a menu, the window losing the focus,
// or the pointer moving with no button down.
window.addEventListener('keydown', endListPress, true);
window.addEventListener('contextmenu', endListPress, true);
window.addEventListener('blur', endListPress);
window.addEventListener(
  'mousemove',
  (e) => {
    if (e.buttons === 0) endListPress();
  },
  true
);

function endListPress() {
  if (!pressingList) return;
  pressingList = false;
  if (renderHeld) {
    renderHeld = false;
    render();
  }
}

/**
 * The error boundary. `renderList` clears the list before refilling it, so a
 * throw partway through would otherwise leave the panel permanently blank
 * with no way back — exactly the silent-blank-screen failure we must never
 * ship. Catching here converts any render fault into the Arabic failure
 * state, and the technical cause goes to `diag` only.
 */
function render() {
  if (pressingList) {
    renderHeld = true;
    return;
  }
  // Every render rebuilds the rows, so a row control holding focus is
  // replaced and focus would fall to <body> (audit 020 ج1).
  const held = heldListFocus();
  try {
    renderCaptureStrip();
    renderList();
    syncTransformMenu();
    // The preview shows what is listed: refilled, or closed if it is gone.
    if (previewWant) requestPreview(previewWant);
    restoreListFocus(held);
  } catch (err) {
    diag('render:threw', err);
    if (phase === 'error') return; // already showing the failure state
    phase = 'error';
    try {
      setListStructure(false);
      listEl.replaceChildren(failureView());
      syncActiveOption();
    } catch {
      // Last resort: the failure view itself could not be built.
      listEl.textContent = 'تعذّر عرض محتوى رفّ';
      listEl.setAttribute('role', 'alert');
      listEl.setAttribute('aria-live', 'assertive');
      listEl.setAttribute('aria-atomic', 'true');
      syncActiveOption();
    }
  }
}

/* Thumbnails are fetched over IPC as base64 data URLs, and Tauri hands every
   IPC reply back by evaluating script ON THE MAIN THREAD. Asking for one per
   image row the moment the row is built therefore queues a large main-thread
   injection per image — with a few hundred saved images that measured as
   SECONDS of frozen main thread immediately after launch, during which the
   menu-bar icon could not be serviced at all: the icon was up, but the first
   clicks went nowhere until the backlog drained.

   The panel is hidden at launch and shows about eight rows at a time, so
   nearly all of that work was for pixels nobody could see. Rows now ask for
   their thumbnail only once they are actually near the viewport. */
let thumbObserver = null;
const pendingThumbs = new Map();

function requestThumb(id, img, thumb) {
  // jsdom and any other environment without the observer keeps the original
  // eager behaviour, which is also the correct fallback: better a slow list
  // than a list with no images.
  if (typeof IntersectionObserver !== 'function') {
    loadThumb(id, img, thumb);
    return;
  }
  if (!thumbObserver) {
    thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = entry.target;
          thumbObserver.unobserve(target);
          const pending = pendingThumbs.get(target);
          if (!pending) continue;
          pendingThumbs.delete(target);
          loadThumb(pending.id, pending.img, target);
        }
      },
      // A screen of lead time, so a thumbnail is already resolving by the
      // time a scrolling user reaches it.
      { root: listEl, rootMargin: '300px 0px' }
    );
  }
  pendingThumbs.set(thumb, { id, img });
  thumbObserver.observe(thumb);
}

/* `renderList` rebuilds every row, orphaning whatever the observer was still
   watching. Dropping those registrations keeps it from pinning detached nodes
   and from firing for rows that no longer exist. */
function resetThumbRequests() {
  if (thumbObserver) thumbObserver.disconnect();
  pendingThumbs.clear();
}

async function loadThumb(id, img, thumb) {
  try {
    const url = await api.getImage(id);
    if (url) {
      thumbs.set(id, url);
      img.src = url;
    } else {
      markThumbUnavailable(thumb, 'missing');
    }
  } catch (err) {
    markThumbUnavailable(thumb, err === PREVIEW_TOO_LARGE ? 'too-large' : 'missing');
  }
}

/** An image with no picture to show says why beside its placeholder: its
 *  file is gone, or only the preview is. A class, not :has() — WebKit 15 on
 *  macOS 12 has no :has(). */
function markThumbUnavailable(thumb, reason) {
  thumb.dataset.state = 'unavailable';
  const row = thumb.closest('.row');
  row?.classList.add(UNAVAILABLE_CLASS[reason]);
  const note = row?.querySelector('.preview-missing');
  if (note) note.textContent = UNAVAILABLE_NOTE[reason];
  if (row?.dataset.id) missingThumbs.set(row.dataset.id, reason);
}

function scrollSelectedIntoView() {
  const row = listEl.querySelector('.row.selected');
  if (!row) return;

  // `Element.scrollIntoView()` may choose the WebView document as an ancestor
  // in WebKit even though the list is the intended scroller. That shifts the
  // entire fixed panel upward and visually drops the header/filters. Adjust
  // only the list's own scroll position so chrome can never move.
  const listRect = listEl.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  // The first row of a day panel brings its heading into view with it.
  const head = row.previousElementSibling?.classList.contains('day-head') ? row.previousElementSibling : null;
  const top = head ? head.getBoundingClientRect().top : rowRect.top;
  if (top < listRect.top) {
    listEl.scrollTop -= listRect.top - top;
  } else if (rowRect.bottom > listRect.bottom) {
    listEl.scrollTop += rowRect.bottom - listRect.bottom;
  }
}

function enqueueMutation(task) {
  const run = mutationQueue.then(task, task);
  mutationQueue = run.catch((err) => diag('mutation:failed', err));
  return run;
}

function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
}

function dismissFeedback({ animate = false } = {}) {
  clearTimeout(toastTimer);
  clearTimeout(toastExitTimer);
  toastTimer = null;
  toastExitTimer = null;
  const generation = ++toastGeneration;

  const finish = () => {
    if (generation !== toastGeneration) return;
    toastEl.classList.remove('is-leaving');
    panelFeedbackEl.hidden = true;
    toastEl.hidden = true;
    toastMessageEl.textContent = '';
    toastUndoEl.hidden = true;
    toastUndoEl.disabled = false;
    toastActionEl.hidden = true;
    toastActionEl.onclick = null;
  };

  if (animate && !panelFeedbackEl.hidden && !reducedMotion()) {
    toastEl.classList.add('is-leaving');
    toastExitTimer = setTimeout(finish, TOAST_EXIT_MS);
  } else {
    finish();
  }
}

function presentToast(
  message,
  { duration = PIN_TOAST_MS, undo = false, kind = 'success', action = null } = {}
) {
  clearTimeout(toastTimer);
  clearTimeout(toastExitTimer);
  toastEl.classList.remove('is-leaving');
  const generation = ++toastGeneration;
  toastEl.dataset.kind = kind;
  const icon =
    kind === 'delete'
      ? TRASH
      : kind === 'error'
        ? ALERT
        : kind === 'pin'
          ? PIN
          : kind === 'unpin'
            ? PIN_TOGGLE
            : CHECK;
  toastIconEl.replaceChildren(createIcon(icon));
  toastMessageEl.textContent = message;
  toastUndoEl.hidden = !undo;
  toastUndoEl.disabled = false;
  // Independent of `undo`: a toast may offer neither, either, or (rare, but
  // not disallowed) both — Delete's five-second Undo and "grant Accessibility"
  // never occur on the same toast today, but nothing here assumes that.
  if (action) {
    toastActionEl.textContent = action.label;
    toastActionEl.setAttribute('aria-label', action.label);
    toastActionEl.onclick = () => {
      action.onClick();
      // The offer was acted on; let the toast finish on its own timer rather
      // than yanking it away mid-click.
    };
    toastActionEl.hidden = false;
  } else {
    toastActionEl.hidden = true;
    toastActionEl.onclick = null;
  }
  toastEl.hidden = false;
  panelFeedbackEl.hidden = false;
  // Through the permanent regions: a failure is an alert, the rest status.
  announce(message, { urgent: kind === 'error', stillWanted: () => generation === toastGeneration });

  toastTimer = setTimeout(() => {
    if (generation !== toastGeneration) return;
    const pending = undo ? activeDelete : null;
    if (pending) {
      activeDelete = null;
      enqueueMutation(async () => {
        try {
          await api.commitDelete(pending.token);
        } catch (err) {
          // A stale expiry is harmless (a newer delete or Undo owns the only
          // receipt); keep technical detail out of the user-facing live region.
          diag('delete:commit-failed', err);
        }
      });
    }
    dismissFeedback({ animate: true });
    scheduleFeedbackDrain();
  }, duration);
}

function scheduleFeedbackDrain() {
  if (feedbackQueue.length === 0 || activeDelete) return;
  const drain = () => {
    if (activeDelete || feedbackQueue.length === 0) return;
    const next = feedbackQueue.shift();
    presentToast(next.message, next.options);
  };
  if (reducedMotion()) queueMicrotask(drain);
  else setTimeout(drain, TOAST_EXIT_MS);
}

function deliverFeedback(message, options = {}) {
  if (activeDelete) {
    feedbackQueue.push({ message, options });
    return;
  }
  presentToast(message, options);
}

async function finalizeActiveDelete() {
  const pending = activeDelete;
  if (!pending) return;
  activeDelete = null;
  dismissFeedback();
  try {
    await api.commitDelete(pending.token);
  } catch (err) {
    diag('delete:commit-failed', err);
  }
}

/** General feedback waits behind an active five-second delete receipt. All
 * callers share the serialized lane, so one toast is visible at a time without
 * shortening the user's Undo protection. */
function showToast(message, duration = PIN_TOAST_MS, kind = 'success', action = null) {
  enqueueMutation(async () => {
    deliverFeedback(message, { duration, kind, action });
  });
}

function locateStateItem(id) {
  for (const layer of ['pinned', 'history']) {
    const index = state[layer].findIndex((item) => item.id === id);
    if (index >= 0) return { layer, index, item: state[layer][index] };
  }
  return null;
}

function removeLocalItem(id) {
  const location = locateStateItem(id);
  if (!location) return null;
  const layer = state[location.layer];
  const before = layer[location.index - 1];
  const after = layer[location.index + 1];
  const [item] = state[location.layer].splice(location.index, 1);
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
  restoreSnapshot(state, snapshot);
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
  if (visible.some((item) => item.id === id)) {
    if (restoreFocus) focusRowAction(id, '.pin-btn');
    return false;
  }
  if (wasSelected && selectedId !== neighbour && visible.some((item) => item.id === neighbour)) {
    selectedId = neighbour;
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
  const at = visible.findIndex((item) => item.id === id);
  const follow = {
    neighbour: visible[at + 1]?.id ?? visible[at - 1]?.id ?? null,
    wasSelected: selectedId === id,
    restoreFocus,
  };
  optimisticPins.set(id, { generation, value: next });
  location.item.isPinned = next;
  // Leaving «مثبّت»: the selection moves before the one redraw, not after.
  const selectionLeaves = follow.wasSelected && filter === 'pinned' && !next;
  if (selectionLeaves && follow.neighbour) selectedId = follow.neighbour;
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
      const selectedBefore = selectedId;
      await refresh();
      // Only what the user has not moved on from meanwhile: the selection
      // the refresh cleared because the row went, and focus that went with it.
      movedFocus =
        followPinnedRow(id, {
          neighbour: follow.neighbour,
          wasSelected: selectedBefore === id && selectedId === null,
          restoreFocus: follow.restoreFocus && focusIsLost(),
        }) || movedFocus;
      if (result?.removed === true) {
        // History did not take it back, and the backend says why (ت٢٩).
        deliverFeedback(UNPIN_REMOVAL_WORDS[result.reason] ?? UNPIN_REMOVAL_WORDS.olderThanHistory, {
          duration: DELETE_TOAST_MS,
          kind: 'delete',
        });
        return;
      }
      deliverFeedback(isPinned ? 'تم تثبيت العنصر' : 'تم إلغاء تثبيت العنصر', {
        duration: PIN_TOAST_MS,
        kind: isPinned ? 'pin' : 'unpin',
      });
    } catch (err) {
      if (optimisticPins.get(id)?.generation === generation) optimisticPins.delete(id);
      const current = locateStateItem(id);
      if (current) current.item.isPinned = previous;
      // Back to the row only from where this change put things.
      if (selectionLeaves && (selectedId === null || selectedId === follow.neighbour)) selectedId = id;
      render();
      const focusUntouched = movedFocus && document.activeElement === searchEl && !query;
      if (restoreFocus && (focusIsLost() || focusUntouched)) focusRowAction(id, '.pin-btn');
      deliverFeedback(errorMessage(err), { duration: PIN_TOAST_MS, kind: 'error' });
    }
  });
}

// What the backend can say, and what رفّ says about it. Anything else gets
// the last line: a sentence the user can act on beats a string they cannot.
const ERROR_MESSAGES = {
  'raff/not-found': 'لم يعد هذا العنصر موجودًا.',
  'raff/save-failed': 'تعذّر حفظ التغيير. حاول مرة أخرى.',
  'raff/paste-failed': 'تعذّر اللصق. المحتوى على الحافظة، الصقه بـ \u2066⌘V\u2069.',
  'raff/undo-no-room': 'لم يعد في سجلّك متّسع لهذا العنصر، فلم يُستعد.',
  'raff/undo-retention': 'انتهت مدة الاحتفاظ بهذا العنصر، فلم يُستعد.',
  'raff/undo-expired': 'انتهت مهلة التراجع، وحُذف العنصر نهائيًا.',
  'raff/label-too-long': 'الاسم أطول من 40 حرفًا.',
  'raff/label-not-pinned': 'التسمية للمثبّتات فقط. ثبّته أولًا بـ⁦⌥P⁩.',
  'raff/clipboard-off': 'هذه نسخة تجربة من رفّ، فلا تصل إلى الحافظة.',
  // The racks (phase 9 codes; `raff/rack-empty` names its rack, so it is
  // worded where it is met).
  'raff/racks-off': 'الرفوف معطّلة. فعّلها من الإعدادات.',
  'raff/no-such-rack': 'لا رفّ بهذا الرقم. غيّر عدد الرفوف من الإعدادات.',
};

/**
 * Turns a backend failure into something worth reading.
 *
 * The raw string could be anything the process produced — a local path, an OS
 * error, a message in English — rendered verbatim in an Arabic interface. The
 * backend names a kind; the wording lives here.
 */
function errorMessage(err) {
  return ERROR_MESSAGES[String(err)] ?? 'تعذّر إتمام العملية. حاول مرة أخرى.';
}

function deleteItem(id, { restoreFocus = false } = {}) {
  if (!id || optimisticDeletedIds.has(id)) return;
  const visibleIndex = visible.findIndex((item) => item.id === id);
  const snapshot = removeLocalItem(id);
  if (!snapshot) return;

  optimisticDeletedIds.add(id);
  if (selectedId === id) {
    selectedId = visible[visibleIndex + 1]?.id ?? visible[visibleIndex - 1]?.id ?? null;
  }
  render();
  if (restoreFocus) searchEl.focus({ preventScroll: true });

  enqueueMutation(async () => {
    await finalizeActiveDelete();
    try {
      const receipt = await api.deleteItem(id);
      if (!receipt?.token) throw new Error('تعذّر إنشاء مهلة التراجع');
      // The row stays marked deleted through its own refresh (Rust no longer
      // lists it either) and becomes the undo receipt in the same step, so no
      // refresh ever finds it neither — and drops its picture before «تراجع».
      await refresh();
      optimisticDeletedIds.delete(id);
      // `after`: refreshes begun from here on know of this receipt.
      activeDelete = { token: receipt.token, snapshot, after: refreshToken };
      presentToast('تم حذف العنصر', {
        duration: DELETE_TOAST_MS,
        undo: true,
        kind: 'delete',
      });
      if (restoreFocus) toastUndoEl.focus({ preventScroll: true });
    } catch (err) {
      optimisticDeletedIds.delete(id);
      restoreLocalItem(snapshot);
      selectedId = id;
      render();
      presentToast(errorMessage(err), { duration: PIN_TOAST_MS, kind: 'error' });
    }
  });
}

function undoLastDelete() {
  const pending = activeDelete;
  if (!pending) return;
  activeDelete = null;
  dismissFeedback();

  // Paint the exact receipt position immediately; native storage remains the
  // authority and the refresh below verifies the durable restoration.
  restoreLocalItem(pending.snapshot);
  optimisticRestores.set(pending.snapshot.item.id, pending.snapshot);
  selectedId = pending.snapshot.item.id;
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
      if (typeof standing === 'string' && selectedId === pending.snapshot.item.id) {
        selectedId = standing;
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
  chosenUnderPointer = id;
  if (previewWant?.mode === 'hover') requestPreview(null);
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
let pasting = false;

function paste(id, plain, transform = null) {
  if (!id || pasting) return;
  pasting = true;
  api
    .pasteItem(id, plain, transform)
    .finally(() => {
      pasting = false;
    })
    .then(async (pasted) => {
      if (pasted === true) return;
      // `targetTaken` (DS-001): a paste already under way took the app to
      // paste into, so nothing was pressed for this one — but its item was
      // written. The panel never sends it while a paste is under way; should
      // one arrive anyway, the one true thing to say is where the item is,
      // and Accessibility is not the reason.
      if (pasted === 'targetTaken') {
        showToast('نُسخ إلى الحافظة — الصقه بـ ⁦⌘V⁩');
        return;
      }
      // Copied only because رفّ itself was in front — Settings, or the
      // welcome's «افتح رفّ» (009): say that, not «grant Accessibility».
      if (pasted === 'copiedOverRaff') {
        // A reason and an instruction: the reading time of the longer toasts.
        showToast(
          'نُسخ إلى الحافظة — لم يُلصق لأن رفّ كان في المقدمة. الصقه بـ \u2066⌘V\u2069.',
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
          'نُسخ إلى الحافظة — الصقه بـ \u2066⌘V\u2069. للصق التلقائي، فعّل إذن تسهيل الوصول.',
          ACCESS_TOAST_MS,
          'success',
          {
            label: 'منح الإذن',
            onClick: () => {
              api.requestAccessibility().catch(() => {});
              api.openAccessibilitySettings().catch(() => {});
            },
          }
        );
      } else {
        showToast('نُسخ إلى الحافظة — الصقه بـ \u2066⌘V\u2069');
      }
    })
    .catch((err) => showToast(errorMessage(err), PIN_TOAST_MS, 'error'));
}

/** The search caret sits after the last character (or the field is empty). */
function caretAtEnd() {
  const end = searchEl.value.length;
  return searchEl.selectionStart === end && searchEl.selectionEnd === end;
}

function copyItem(id) {
  api
    .copyItem(id)
    .then(() => showToast('نُسخ إلى الحافظة'))
    .catch((err) => showToast(errorMessage(err), PIN_TOAST_MS, 'error'));
}

function moveSelection(delta) {
  if (visible.length === 0) return;
  const index = visible.findIndex((i) => i.id === selectedId);
  const next =
    index < 0
      ? delta < 0
        ? visible.length - 1
        : 0
      : Math.min(visible.length - 1, Math.max(0, index + delta));
  setSelection(visible[next].id);
}

/**
 * Moves the selection by touching the two rows that change.
 *
 * `renderList` is deliberately not involved: rebuilding every row to move a
 * highlight one line is what made arrow keys lag on a full shelf. The three
 * things that must stay in step with the selection — the announced row, the
 * shortcut bar and the scroll position — are synced explicitly instead.
 */
function setSelection(id) {
  if (selectedId === id) return;
  selectedId = id;
  const previous = listEl.querySelector('.row.selected[role="option"]');
  if (previous) {
    previous.classList.remove('selected');
    previous.setAttribute('aria-selected', 'false');
  }
  const next = [...listEl.querySelectorAll('.row[role="option"]')].find(
    (row) => row.dataset.id === id
  );
  if (next) {
    next.classList.add('selected');
    next.setAttribute('aria-selected', 'true');
  }
  syncActiveOption();
  syncShortcutBar();
  scrollSelectedIntoView();
  // An open preview follows the selection — and from now on, the keyboard.
  if (previewWant && id) requestPreview({ id, mode: 'held' });
}

// Rows whose match lives past `PREVIEW_MAX_CHARS`, for the query that found
// them. Kept beside the query so an answer that arrives after the user has
// typed on can never widen the wrong result.
let deepMatches = { query: '', ids: null };
let deepSearchToken = 0;

/**
 * Asks Rust about the text the panel was never sent.
 *
 * The local filter has already painted; this only widens what it found. A
 * superseded answer is dropped rather than rendered, and a failure leaves the
 * local result standing — searching less is a far better failure than an
 * empty shelf.
 */
async function askForDeepMatches(forQuery) {
  const token = ++deepSearchToken;
  // Rust is asked about the phrase alone: «من:» and the day words narrow
  // here, over whatever it finds. A plain query goes as it was typed.
  const parsed = parseQuery(forQuery);
  const phrase = parsed.textRaw === forQuery.trim() ? forQuery : parsed.textRaw;
  if (!phrase.trim()) {
    deepMatches = { query: '', ids: null };
    return;
  }
  try {
    const ids = await api.searchItems(phrase);
    if (token !== deepSearchToken) return;
    deepMatches = { query: forQuery, ids: new Set(ids) };
    render();
    // What Rust found widens the count: say it once typing has paused.
    if (query === forQuery) announceCountSoon();
  } catch (err) {
    diag('search:deep-failed', err);
  }
}

function setFilter(next) {
  const segments = [...filtersEl.querySelectorAll('.segment')];
  if (!segments.some((segment) => segment.dataset.filter === next)) return;
  const changed = filter !== next;
  filter = next;
  for (const seg of segments) {
    const on = seg.dataset.filter === next;
    seg.classList.toggle('is-active', on);
    seg.setAttribute('aria-selected', String(on));
    seg.tabIndex = on ? 0 : -1;
  }
  if (changed) render();
}

// Bumped on every refresh() call so a slower in-flight request can never
// clobber a fresher one, and a failed request just leaves this refresh a
// no-op instead of corrupting `state` — the next trigger (panel://shown,
// raff://changed, window focus) retries cleanly.
let refreshToken = 0;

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
  if (activeDelete) ids.add(activeDelete.snapshot.item.id);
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
  const token = ++refreshToken;
  const attempts = retry ? RETRY_DELAYS_MS.length + 1 : 1;

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      await sleep(RETRY_DELAYS_MS[attempt - 1]);
      if (token !== refreshToken) return 'superseded'; // superseded while backing off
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
      if (token !== refreshToken) return 'superseded'; // a newer refresh already won
      racks = nextRacks && Array.isArray(nextRacks.racks) ? nextRacks : null;
      // Keep local, immediately-painted mutations stable while their serialized
      // native commands are still in flight. The authoritative refresh after
      // each command clears these overlays.
      // The saved language, should this window have started on another.
      syncLanguage(next.settings);
      state = {
        ...next,
        pinned: (next.pinned ?? []).filter((item) => !optimisticDeletedIds.has(item.id)),
        history: (next.history ?? []).filter((item) => !optimisticDeletedIds.has(item.id)),
      };
      for (const item of [...state.pinned, ...state.history]) {
        const optimistic = optimisticPins.get(item.id);
        if (optimistic) item.isPinned = optimistic.value;
      }
      for (const snapshot of optimisticRestores.values()) restoreSnapshot(state, snapshot);
      // Rust no longer holds this receipt — «مسح السجل» made the delete final
      // (ت٤٥ ب٣): «تراجع» would offer what cannot come back. Only a refresh
      // begun after the receipt is trusted to know of it.
      if (
        activeDelete &&
        token > activeDelete.after &&
        next.undoToken !== undefined &&
        next.undoToken !== activeDelete.token
      ) {
        activeDelete = null;
        // Gone at once, not after the exit: nothing to press in the meantime.
        toastUndoEl.hidden = true;
        dismissFeedback({ animate: true });
        scheduleFeedbackDrain();
      }
      forgetPicturesOfGoneItems(next);
      phase = 'ready';
      diag('refresh:ok', {
        items: (next?.pinned?.length ?? 0) + (next?.history?.length ?? 0),
      });
      render();
      return 'ok';
    } catch (err) {
      if (token !== refreshToken) return 'superseded';
      diag('refresh:failed', err);
    }
  }

  if (token !== refreshToken) return 'superseded';
  // Only escalate to the failure state when there is nothing on screen. If an
  // earlier fetch succeeded, keep the last good list rather than blanking a
  // working panel over a transient hiccup.
  if (phase !== 'ready') {
    phase = 'error';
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
  query = '';
  selectedId = null;
  searchEl.value = '';
  searchEl.focus();
  render();
});
filtersEl.addEventListener('click', (e) => {
  const seg = e.target.closest('.segment');
  if (seg) setFilter(seg.dataset.filter);
});

filtersEl.addEventListener('keydown', (e) => {
  const segments = [...filtersEl.querySelectorAll('.segment')];
  const current = e.target.closest?.('.segment');
  const index = segments.indexOf(current);
  if (index < 0) return;

  let nextIndex = null;
  // The tablist is RTL: ArrowLeft advances through the visually leftward
  // sequence, while ArrowRight returns toward the right edge.
  if (e.key === 'ArrowLeft') nextIndex = (index + 1) % segments.length;
  else if (e.key === 'ArrowRight') nextIndex = (index - 1 + segments.length) % segments.length;
  else if (e.key === 'Home') nextIndex = 0;
  else if (e.key === 'End') nextIndex = segments.length - 1;

  if (nextIndex === null) return;
  e.preventDefault();
  e.stopPropagation();
  const next = segments[nextIndex];
  setFilter(next.dataset.filter);
  next.focus();
});

// ─── Preview (Figma «05 · التفاصيل» 45:5325; decisions ت٣٢) ─────────────────

const previewEl = document.getElementById('preview');
const previewKindEl = document.getElementById('preview-kind');
const previewTransformEl = previewEl.querySelector('[data-action="transform"]');
const previewLabelBtn = previewEl.querySelector('[data-action="label"]');
const previewBareLabelRow = document.getElementById('preview-bare-label');

/** The row of the two goes when neither is offered. */
function syncBareLabelRow() {
  previewBareLabelRow.hidden = previewTransformEl.hidden && previewLabelBtn.hidden;
}
const previewLabelText = document.getElementById('preview-label-text');
const labelForm = document.getElementById('preview-label-form');
const labelInput = document.getElementById('preview-label-input');
const previewWhenEl = document.getElementById('preview-when');
const previewSizeEl = document.getElementById('preview-size');
const previewBodyEl = document.getElementById('preview-body');
const previewNotesEl = document.getElementById('preview-notes');
const previewPinLabelEl = document.getElementById('preview-pin-label');
const PREVIEW_TEXT_LIMIT = 1000; // what Rust sends of a long text (PREVIEW_MAX_CHARS)
const GRID_COLUMNS = 3;

for (const slot of previewEl.querySelectorAll('.preview-icon')) {
  slot.replaceWith(createIcon({ copy: COPY, pin: PIN, trash: TRASH }[slot.dataset.icon]));
}

/** What the preview should show — `{ id, mode }`, `mode` 'hover' (it closes
 *  when the pointer leaves) or 'held' (keys or a right-click: it stays). */
let previewWant = null;
/** The side the window is widened to while the preview is on screen. */
let previewSide = null;
let previewSync = Promise.resolve();

/** Asks for `want` (or none); applied in order, latest request wins. */
function requestPreview(want) {
  previewWant = want;
  previewSync = previewSync.then(applyPreview).catch((err) => diag('preview:failed', err));
  return previewSync;
}

async function applyPreview() {
  const want = previewWant;
  const item = want && visible.find((candidate) => candidate.id === want.id);
  if (!item) {
    if (want) previewWant = null;
    return closePreviewWindow();
  }
  if (!previewSide) {
    const side = await api.panelPreviewSide();
    if (previewWant !== want) return; // superseded while measuring
    if (side !== 'left' && side !== 'right') {
      previewWant = null; // no room beside the panel on this screen
      // Asked for by a key or a right-click: say why nothing happened.
      if (want.mode === 'held') showToast('لا متّسع للمعاينة بجانب اللوحة على هذه الشاشة');
      return;
    }
    // The panel is pinned to its edge before the window widens away from it.
    document.documentElement.dataset.preview = side;
    previewSide = side;
    fillPreview(item);
    previewEl.hidden = false;
    // Keys keep the focus in the search, so a screen reader hears it opened.
    if (want.mode === 'held') announcePreview(`معاينة ${previewKindEl.textContent} — Esc يغلقها`);
    await api.setPanelPreview(side);
    return;
  }
  fillPreview(item);
}

function announcePreview(message) {
  announce(message);
}

/** A preview that goes takes its name field with it, and the keyboard the
 *  field had goes back to search — never left in a field nobody can see. */
function dropLabelField() {
  closeLabelField({ refocus: document.activeElement === labelInput });
}

async function closePreviewWindow() {
  if (!previewSide) return;
  dropLabelField();
  previewSide = null;
  previewEl.hidden = true;
  delete previewEl.dataset.id;
  await api.setPanelPreview(null);
  if (!previewSide) delete document.documentElement.dataset.preview;
}

/** Closed by Esc, Space or ⌘Y: hover may not reopen it until the pointer moves. */
function closePreviewByHand() {
  hoverIntent.cancel();
  disarmHover();
  requestPreview(null);
}

/** Enter (⌥ for plain), ⌘C, ⌥P, ⌥L and ⌘⌫ — the keys that act on one item. */
function actsOnItem(e) {
  if (e.shiftKey) return false;
  if (e.key === 'Enter' && !e.metaKey) return true;
  if (e.ctrlKey) return false;
  if (e.metaKey && !e.altKey && (e.code === 'KeyC' || e.key === 'Backspace')) return true;
  return e.altKey && !e.metaKey && (e.code === 'KeyP' || e.code === 'KeyL');
}

/** ⌥L (Sultan, 2026-10-22): the selected pinned item's name field, in its
 *  preview held open. A history row is told why not. */
async function labelFromKeys(id) {
  const item = visible.find((entry) => entry.id === id);
  if (!item) return;
  if (!item.isPinned) {
    showToast(ERROR_MESSAGES['raff/label-not-pinned'], PIN_TOAST_MS, 'error');
    return;
  }
  if (previewWant?.id !== id || previewEl.hidden) await requestPreview({ id, mode: 'held' });
  if (previewEl.dataset.id !== id || previewEl.hidden) return;
  // Already open (the keyboard went back to search): back to it, as typed.
  if (!labelForm.hidden) labelInput.focus({ preventScroll: true });
  else openLabelField(id);
}

/** The panel was hidden, and Rust narrowed its window with it. */
function resetPreview() {
  dropLabelField();
  hoverIntent.cancel();
  disarmHover();
  chosenUnderPointer = null;
  previewWant = null;
  previewSide = null;
  previewEl.hidden = true;
  delete previewEl.dataset.id;
  delete document.documentElement.dataset.preview;
}

function togglePreviewFromKeys() {
  if (previewWant) {
    closePreviewByHand();
    return;
  }
  if (!selectedId && visible[0]) setSelection(visible[0].id);
  if (selectedId) requestPreview({ id: selectedId, mode: 'held' });
}

let previewBodyText = null;

function fillPreview(item) {
  const sameItem = previewEl.dataset.id === item.id;
  previewEl.dataset.id = item.id;
  previewEl.dataset.type = item.type;
  // Only where a transform would change the item.
  previewTransformEl.hidden = changingTransforms(item.id).length === 0;
  // A name is the shelf's (IMP-07). Another item closes an open field, and
  // the keyboard it had goes back to search.
  // So does the same item no longer pinned (unpinned with the field open).
  if (!sameItem || !item.isPinned) dropLabelField();
  previewLabelBtn.hidden = !item.isPinned || !labelForm.hidden;
  previewLabelText.textContent = item.label ? 'تغيير الاسم' : 'تسمية';
  syncBareLabelRow();
  previewKindEl.textContent = item.type === 'code' ? 'شفرة' : contentTypeIcon(item.type).label;
  previewWhenEl.textContent = [
    timeAgo(item.createdAt),
    item.sourceApp ? `من \u2068${item.sourceApp}\u2069` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const chars = [...item.text].length;
  previewSizeEl.hidden = item.type === 'image';
  previewSizeEl.textContent =
    chars > PREVIEW_TEXT_LIMIT
      ? `أكثر من ${formatNumber(PREVIEW_TEXT_LIMIT)} حرف`
      : plural('core.count.chars', chars);

  // Re-rendering the list refills the preview; rebuild only what changed.
  if (!sameItem || previewBodyText !== item.text) {
    previewBodyText = item.text;
    previewBodyEl.replaceChildren(previewContent(item));
  }
  previewBodyEl.scrollTop = sameItem ? previewBodyEl.scrollTop : 0;

  const notes = [];
  const counts = [
    item.copyCount > 0 ? `نُسخ ${plural('core.count.times', item.copyCount)}` : null,
    item.pasteCount > 0 ? `لُصق ${plural('core.count.times', item.pasteCount)}` : null,
  ].filter(Boolean);
  // Said on their own: the «التعلّم» tab they pointed to is gone (ت١٠٨).
  if (counts.length > 0) notes.push(counts.join(' · '));
  const retentionDays = state.settings?.retentionDays ?? 0;
  if (item.isPinned) {
    notes.push('مثبّت: لا يُحذف بمرور الوقت');
  } else if (retentionDays > 0) {
    const left = Math.ceil((item.createdAt + retentionDays * 86_400_000 - Date.now()) / 86_400_000);
    notes.push(left < 1 ? 'يُحذف اليوم ما لم يُثبَّت' : `يُحذف بعد ${plural('core.count.days', left)} ما لم يُثبَّت`);
  }
  previewNotesEl.replaceChildren(
    ...notes.map((line) => {
      const p = document.createElement('p');
      p.textContent = line;
      return p;
    })
  );
  previewPinLabelEl.textContent = item.isPinned ? 'إلغاء التثبيت' : 'تثبيت';
}

/** Originals already fetched for the preview, the latest few. */
const fullImages = new Map();
const FULL_IMAGE_CACHE = 4;
const FULL_IMAGE_SETTLE_MS = 150;

function rememberFullImage(id, url) {
  fullImages.delete(id);
  fullImages.set(id, url);
  while (fullImages.size > FULL_IMAGE_CACHE) fullImages.delete(fullImages.keys().next().value);
}

function previewContent(item) {
  if (item.type === 'image') {
    const frame = document.createElement('div');
    frame.className = 'preview-picture';
    const img = document.createElement('img');
    img.alt = item.text;
    img.decoding = 'async';
    const show = (src) => {
      if (src && previewEl.dataset.id === item.id) img.src = src;
    };
    const note = (reason) => {
      if (previewEl.dataset.id !== item.id) return;
      const missing = document.createElement('p');
      missing.className = 'preview-missing-note';
      missing.textContent = UNAVAILABLE_NOTE[reason];
      frame.replaceChildren(missing);
    };
    img.addEventListener('error', () => note('too-large'));
    // The thumbnail at once if the list has it, then the original (sharper
    // at 308pt) in its place — fetched only once the preview has settled on
    // this picture, and kept for the next few.
    if (fullImages.has(item.id)) {
      show(fullImages.get(item.id));
    } else {
      if (thumbs.has(item.id)) show(thumbs.get(item.id));
      setTimeout(() => {
        if (previewEl.dataset.id !== item.id) return; // moved on
        api
          .getFullImage(item.id)
          .then((url) => {
            if (!url) {
              if (!thumbs.has(item.id)) note('missing');
              return;
            }
            rememberFullImage(item.id, url);
            show(url);
          })
          .catch((err) => {
            if (err === PREVIEW_TOO_LARGE) note('too-large');
            else diag('preview:image-failed', err);
          });
      }, FULL_IMAGE_SETTLE_MS);
    }
    frame.append(img);
    return frame;
  }
  const text = document.createElement('div');
  text.className = 'preview-text';
  if (item.type === 'link') text.classList.add('is-link');
  else if (item.type === 'code') text.classList.add('is-code');
  text.dir = 'auto';
  text.textContent = item.text; // clip content → textContent
  return text;
}

// Pressing a preview button never takes the focus from the search — the
// name field excepted, which is typed in.
previewEl.addEventListener('mousedown', (e) => {
  if (!isWritable(e.target)) e.preventDefault();
});

// ─── «لصق محوَّلًا» (phase 10; Sultan's decisions of 2026-12-02) ──────────
// ⌃⏎ (it was «لصق بلا تشكيل») opens seven transforms by the selected row. The
// numbers are fixed, by the key's place so they work on the Arabic layout
// too; one that would not change the item stays in its place, dimmed, and
// the first that would is where ↵ starts — ⌃⏎ ↵ on text with tashkeel is
// what ⌃⏎ was. With nothing to change, or a picture, ⌃⏎ is ⏎. Rust turns
// the full text; this only asks logic.js which transforms change the item.

const transformPop = document.getElementById('transform-pop');
const transformMenu = document.getElementById('transform-menu');
const transformItems = TRANSFORMS.map((t, index) => {
  const el = document.createElement('div');
  el.className = 'transform-item';
  el.id = `transform-item-${index + 1}`;
  el.setAttribute('role', 'menuitem');
  el.setAttribute('aria-keyshortcuts', String(index + 1));
  el.setAttribute('aria-label', t.label);
  el.dataset.transform = t.id;
  const key = document.createElement('bdi');
  key.className = 'transform-key';
  key.setAttribute('aria-hidden', 'true');
  key.textContent = String(index + 1);
  const label = document.createElement('span');
  label.className = 'transform-label';
  label.textContent = t.label;
  const example = document.createElement('span');
  example.className = 'transform-example';
  example.setAttribute('aria-hidden', 'true');
  if (Array.isArray(t.example)) {
    const [before, after] = t.example.map((text) => {
      const part = document.createElement('bdi');
      part.textContent = text;
      return part;
    });
    example.append(before, ' ← ', after);
  } else if (t.example) {
    example.textContent = t.example;
  }
  el.append(key, label, example);
  transformMenu.append(el);
  return el;
});
const TRANSFORM_GAP = 4;

/** The transforms that would change this item: what the menu offers. A
 *  long text reaches the panel cut (`PREVIEW_MAX_CHARS`) while Rust turns all
 *  of it, so on a cut one every transform is offered — none is called
 *  unchanged on the strength of a part (review 2026-12-02). A link is never
 *  offered «بتصحيح التخطيط»: it is copied, not typed on the wrong layout, so
 *  ⌃⏎ on a link nothing else changes stays ⏎ (Sultan, 2026-12-02). */
function changingTransforms(id) {
  const item = visible.find((entry) => entry.id === id);
  if (!item || item.type === 'image') return [];
  const cut = [...item.text].length > PREVIEW_TEXT_LIMIT;
  return TRANSFORMS.filter((t) => !(t.id === 'layout' && item.type === 'link'))
    .filter((t) => cut || transformChanges(t.id, item.text))
    .map((t) => t.id);
}

const transformEnabled = (index) => transformItems[index]?.getAttribute('aria-disabled') === 'false';

function setTransformActive(index) {
  transformActive = index;
  transformItems.forEach((el, i) => el.classList.toggle('is-active', i === index));
  if (index >= 0) transformMenu.setAttribute('aria-activedescendant', transformItems[index].id);
}

/** The next offered transform `step` away, round the ends. */
function moveTransformActive(step) {
  const count = transformItems.length;
  for (let k = 1; k <= count; k += 1) {
    const index = (((transformActive + step * k) % count) + count) % count;
    if (transformEnabled(index)) return setTransformActive(index);
  }
}

/** Opens the menu for `id`; false when no transform would change it. */
function openTransformMenu(id) {
  const changing = new Set(changingTransforms(id));
  if (changing.size === 0) return false;
  transformFor = id;
  previewTransformEl.setAttribute('aria-expanded', 'true');
  for (const el of transformItems) {
    el.setAttribute('aria-disabled', String(!changing.has(el.dataset.transform)));
  }
  transformPop.hidden = false;
  placeTransformMenu();
  setTransformActive(transformItems.findIndex((el) => changing.has(el.dataset.transform)));
  transformMenu.focus({ preventScroll: true });
  return true;
}

function closeTransformMenu({ refocus = true } = {}) {
  if (transformFor === null) return;
  transformFor = null;
  previewTransformEl.setAttribute('aria-expanded', 'false');
  setTransformActive(-1);
  transformMenu.removeAttribute('aria-activedescendant');
  transformPop.hidden = true;
  if (refocus) searchEl.focus({ preventScroll: true });
}

function applyTransform(index) {
  // A paste still answering (DS-001): the menu waits with the choice rather
  // than closing on a press that would do nothing.
  if (!transformEnabled(index) || pasting) return;
  const id = transformFor;
  const transform = transformItems[index].dataset.transform;
  closeTransformMenu();
  paste(id, false, transform);
}

/** Under the row it acts on, or over it where the list ends first. */
function placeTransformMenu() {
  const panelBox = panelEl.getBoundingClientRect();
  const row = [...listEl.querySelectorAll('.row[data-id]')].find((el) => el.dataset.id === transformFor);
  const bottom = listEl.getBoundingClientRect().bottom - panelBox.top;
  const height = transformPop.offsetHeight;
  let top = bottom - height - TRANSFORM_GAP;
  if (row) {
    const box = row.getBoundingClientRect();
    const below = box.bottom - panelBox.top + TRANSFORM_GAP;
    top = below + height <= bottom ? below : box.top - panelBox.top - TRANSFORM_GAP - height;
  }
  transformPop.style.top = `${Math.max(TRANSFORM_GAP, Math.round(top))}px`;
}

/** After a render: closed if its item is gone, beside its row again if not. */
function syncTransformMenu() {
  if (transformFor === null) return;
  if (!visible.some((entry) => entry.id === transformFor)) closeTransformMenu();
  else placeTransformMenu();
}

/** The menu owns the keyboard while it is open: nothing reaches the list,
 *  the search or the panel's other keys. A held key is one press. */
function transformMenuKey(e) {
  e.preventDefault();
  switch (e.key) {
    case 'Escape':
    case 'Tab':
      closeTransformMenu();
      return;
    case 'ArrowDown':
      moveTransformActive(1);
      return;
    case 'ArrowUp':
      moveTransformActive(-1);
      return;
    case 'Home':
      setTransformActive(transformItems.findIndex((_, i) => transformEnabled(i)));
      return;
    case 'End':
      setTransformActive(transformItems.findLastIndex((_, i) => transformEnabled(i)));
      return;
  }
  if (e.repeat) return;
  if (e.key === 'Enter') {
    applyTransform(transformActive);
    return;
  }
  const digit = /^(?:Digit|Numpad)([1-9])$/u.exec(e.code);
  if (digit && !e.metaKey && !e.ctrlKey && !e.altKey) applyTransform(Number(digit[1]) - 1);
}

// The mouse: resting on an item makes it the active one, a click pastes
// it, and pressing never takes the keyboard from the menu.
transformMenu.addEventListener('mousedown', (e) => e.preventDefault());
transformMenu.addEventListener('mousemove', (e) => {
  const index = transformItems.indexOf(e.target.closest?.('.transform-item'));
  if (index >= 0 && index !== transformActive && transformEnabled(index)) setTransformActive(index);
});
transformMenu.addEventListener('click', (e) => {
  const index = transformItems.indexOf(e.target.closest?.('.transform-item'));
  if (index >= 0) applyTransform(index);
});
// A press anywhere else closes it, as a menu does — but its own button in
// the preview toggles it, on the click.
document.addEventListener(
  'mousedown',
  (e) => {
    if (transformFor === null || transformPop.contains(e.target)) return;
    if (previewTransformEl.contains(e.target)) return;
    closeTransformMenu();
  },
  true
);

function openLabelField(id) {
  const item = [...state.pinned, ...state.history].find((entry) => entry.id === id);
  if (!item?.isPinned) return;
  // A name being typed holds the preview: the pointer wandering off a hover
  // preview no longer closes it, nor does resting on another row.
  if (previewWant) previewWant.mode = 'held';
  labelInput.value = item.label ?? '';
  labelForm.hidden = false;
  previewLabelBtn.hidden = true; // the field takes the button's place
  syncBareLabelRow();
  labelInput.focus({ preventScroll: true });
  labelInput.select();
}

function closeLabelField({ refocus = true } = {}) {
  if (labelForm.hidden) return;
  labelForm.hidden = true;
  const shown = visible.find((entry) => entry.id === previewEl.dataset.id);
  previewLabelBtn.hidden = !shown?.isPinned;
  syncBareLabelRow();
  if (refocus) searchEl.focus({ preventScroll: true });
}

labelForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const id = previewEl.dataset.id;
  const label = labelInput.value.trim();
  closeLabelField();
  if (!id) return;
  const item = state.pinned.find((entry) => entry.id === id);
  if (item && (item.label ?? '') === label) return; // nothing changed, nothing written
  enqueueMutation(async () => {
    try {
      await api.setLabel(id, label || null);
      await refresh();
    } catch (err) {
      deliverFeedback(errorMessage(err), { duration: PIN_TOAST_MS, kind: 'error' });
    }
  });
});

// The field's keys are the field's: Enter saves (submit), Escape cancels;
// none reaches the panel's own keys (paste, close the preview…).
labelInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') {
    e.preventDefault();
    closeLabelField();
  } else if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    labelForm.requestSubmit();
  }
});
previewEl.addEventListener('click', (e) => {
  const button = e.target.closest?.('[data-action]');
  const id = previewEl.dataset.id;
  if (!button || !id) return;
  switch (button.dataset.action) {
    case 'paste':
      paste(id, false);
      return;
    case 'plain':
      paste(id, true);
      return;
    case 'transform':
      if (transformFor === null) openTransformMenu(id);
      else closeTransformMenu();
      return;
    case 'label':
      openLabelField(id);
      return;
    case 'copy':
      copyItem(id);
      return;
    case 'pin':
      togglePinItem(id);
      return;
    case 'delete':
      deleteItem(id);
      return;
  }
});

// Hover previews only: it never selects, focuses, copies or pastes.
const hoverIntent = createHoverIntent({
  isOpen: () => Boolean(previewWant),
  onRest(id) {
    if (previewWant?.mode === 'held') return; // keys or a right-click own it now
    requestPreview({ id, mode: 'hover' });
  },
  onAway() {
    if (previewWant?.mode === 'hover') requestPreview(null);
  },
});

// A panel that appears under a resting pointer has not been pointed at: WebKit
// re-sends the pointer where it already is when content changes under it.
// Hover counts again once the pointer has actually moved.
let hoverArmed = true;
let armedFrom = null;
/** The row a click chose, while the pointer has not left it (`chooseClicked`). */
let chosenUnderPointer = null;

function disarmHover() {
  hoverArmed = false;
  armedFrom = null;
}

// Rows that move under a parked pointer (a keystroke re-rendering the list,
// an arrow scrolling it) are reported at the point the pointer already had;
// only a new point is someone pointing.
let lastPointer = null;

function onPointer(e) {
  const target = e.target;
  if (!target?.closest) return;
  // A row being dragged over the others is no one resting on them.
  if (rowDrag?.ghost) return;
  const point = { x: e.clientX, y: e.clientY };
  const still = lastPointer && lastPointer.x === point.x && lastPointer.y === point.y;
  lastPointer = point;
  if (still) {
    if (previewEl.contains(target)) hoverIntent.hold();
    return;
  }
  if (!hoverArmed) {
    if (!armedFrom) armedFrom = { x: e.clientX, y: e.clientY };
    if (Math.hypot(e.clientX - armedFrom.x, e.clientY - armedFrom.y) < 4) return;
    hoverArmed = true;
  }
  if (previewEl.contains(target)) {
    hoverIntent.hold();
    return;
  }
  const row = target.closest('#list .row[data-id]');
  if (row && row.dataset.id === chosenUnderPointer) return;
  chosenUnderPointer = null;
  if (row) hoverIntent.over(row.dataset.id, e.clientX, e.clientY);
  else if (panelEl.contains(target)) hoverIntent.between();
}
document.addEventListener('mouseover', onPointer);
document.addEventListener('mousemove', onPointer);
document.addEventListener('mouseout', (e) => {
  const to = e.relatedTarget;
  if (to && (panelEl.contains(to) || previewEl.contains(to))) return;
  hoverIntent.away();
});

// ─── Keyboard (full control — mouse optional) ─────────────────────────────

function setQuickSlotsVisible(on) {
  panelEl.classList.toggle('show-slots', on);
}

window.addEventListener('keyup', (e) => {
  if (e.key === 'Meta' || !e.metaKey) setQuickSlotsVisible(false);
});
window.addEventListener('blur', () => setQuickSlotsVisible(false));

window.addEventListener('keydown', (e) => {
  // A rack's shortcut is taken from every app once the engine registers it
  // (phase 11), the panel's own keys included — ⌘Y chosen for a rack is the
  // rack's, not the preview's. So it is asked first, as Rust will take it.
  // Esc calls a drag off first, before it closes anything else.
  if (e.key === 'Escape' && cancelRowDrag()) {
    e.preventDefault();
    return;
  }
  const rackKey = rackKeyFor(e);
  if (rackKey) {
    e.preventDefault();
    if (!e.repeat) handleRackKey(rackKey.action, rackKey.n);
    return;
  }
  if (transformFor !== null) {
    transformMenuKey(e);
    return;
  }
  if (e.key === 'Meta') {
    setQuickSlotsVisible(true);
    return;
  }
  // Esc closes the preview before it closes anything else — and it stays
  // closed: a pointer still resting on the row has to move to ask again.
  if (e.key === 'Escape' && previewWant) {
    e.preventDefault();
    closePreviewByHand();
    return;
  }
  // ⌘Y toggles the preview of the selection (Quick Look's key); so does Space
  // while there is nothing typed — with a query, Space is a space. A held key
  // repeats; it is still one press.
  const previewKey =
    (e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyY') ||
    (e.key === ' ' && !e.metaKey && !e.altKey && !e.ctrlKey && !query && !isIndependentControl(e.target));
  if (previewKey) {
    e.preventDefault();
    if (!e.repeat) togglePreviewFromKeys();
    return;
  }
  // The keys the preview shows (↵ ⌥↵ ⌘C ⌥P ⌘⌫) act on the item it shows: an
  // item previewed by hover or a right-click becomes the selection first.
  if (previewWant && previewWant.id !== selectedId && actsOnItem(e)) {
    setSelection(previewWant.id);
  }
  // The keys below that act on an item act once however long they are held
  // (DS-008): the repeats are still prevented, so they reach nothing else.
  if (e.metaKey && !e.ctrlKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
    const item = visible[Number(e.code.slice(5)) - 1];
    e.preventDefault();
    if (item && !e.repeat) {
      setSelection(item.id);
      paste(item.id, e.altKey);
    }
    return;
  }
  if (e.metaKey && (e.code === 'Comma' || e.key === ',')) {
    e.preventDefault();
    api.openSettings();
    return;
  }
  if (e.metaKey && e.code === 'KeyF') {
    e.preventDefault();
    searchEl.focus();
    searchEl.select();
    return;
  }
  if (e.metaKey && e.code === 'KeyR') {
    e.preventDefault();
    recover();
    return;
  }
  if (
    e.metaKey &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    e.code === 'KeyZ' &&
    activeDelete
  ) {
    e.preventDefault();
    undoLastDelete();
    return;
  }
  // With a query too (phase 7): the row's buttons left the tab order, so in
  // search these keys are the keyboard's only way to the item.
  if (
    selectedId &&
    e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    e.code === 'KeyP'
  ) {
    e.preventDefault();
    if (!e.repeat) togglePinItem(selectedId); // held down: pinned once, not flipped back
    return;
  }
  // By the key's place (`code`), as ⌥P: the same key in every layout.
  if (
    selectedId &&
    e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    e.code === 'KeyL'
  ) {
    e.preventDefault();
    if (!e.repeat) labelFromKeys(selectedId); // held down: one press
    return;
  }
  if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key === 'Backspace') {
    // A text field (the search input) owns ⌘⌫ for native delete-to-start while
    // there is text before its caret. With the caret at the start (or no
    // query), ⌘⌫ deletes nothing there, so it deletes the selected row — in
    // search too, now that the row's own button is out of the tab order.
    const caretAtStart = searchEl.selectionStart === 0 && searchEl.selectionEnd === 0;
    if (searchEl.value.length > 0 && !caretAtStart) return;
    e.preventDefault();
    // Held down, each repeat would delete the next row and make the previous
    // delete final, leaving «تراجع» only the last one.
    if (selectedId && !e.repeat) deleteItem(selectedId, { restoreFocus: true });
    return;
  }

  // ⌥↑ ⌥↓ in «مثبّت»: the selected pinned item moves, once per press.
  if (
    (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
    e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    !isIndependentControl(e.target) &&
    canReorderByKeys()
  ) {
    e.preventDefault();
    if (!e.repeat) movePinned(selectedId, e.key === 'ArrowUp' ? -1 : 1);
    return;
  }

  // Buttons and the roving filter tabs own their native activation keys. The
  // search input is the one exception: Arrow/Page/Enter intentionally operate
  // the active option while its text caret keeps DOM focus.
  if (isIndependentControl(e.target)) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (query) {
        query = '';
        selectedId = null;
        searchEl.value = '';
        render();
      } else {
        hidePanel();
      }
    }
    return;
  }

  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault();
      moveSelection(isGrid() ? GRID_COLUMNS : 1);
      return;
    case 'ArrowUp':
      e.preventDefault();
      moveSelection(isGrid() ? -GRID_COLUMNS : -1);
      return;
    case 'ArrowLeft':
    case 'ArrowRight':
      // Across the grid; RTL, so ← is the next card. A typed query keeps its
      // caret, except at the end of the text, where it has nowhere to go.
      if (!isGrid() || (isWritable(document.activeElement) && !caretAtEnd())) return;
      e.preventDefault();
      moveSelection(e.key === 'ArrowLeft' ? 1 : -1);
      return;
    case 'PageDown':
      e.preventDefault();
      moveSelection(6);
      return;
    case 'PageUp':
      e.preventDefault();
      moveSelection(-6);
      return;
    case 'Enter':
      e.preventDefault();
      if (e.repeat) return;
      // ⌥⏎ = لصق كنص عادي. ⌃⏎ = «لصق محوَّلًا» (phase 10) where a transform
      // would change the item, as the preview's button; elsewhere it is ⏎.
      if (e.ctrlKey && !e.altKey && openTransformMenu(selectedId)) return;
      paste(selectedId, e.altKey);
      return;
    case 'Escape':
      e.preventDefault();
      if (query) {
        query = '';
        selectedId = null;
        searchEl.value = '';
        render();
      } else {
        hidePanel();
      }
      return;
  }
  if (e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyC') {
    // In search too (phase 7), as ⌥P and ⌘⌫: the keyboard's way to the item.
    // Preserve native copy for an actual text selection in the search field.
    // With no selection, ⌘C remains Raff's fast copy-item shortcut even though
    // the panel deliberately keeps search focused while it is open.
    if (isWritable(document.activeElement)) {
      const start = searchEl.selectionStart;
      const end = searchEl.selectionEnd;
      if (start !== null && end !== null && start !== end) return;
    }
    e.preventDefault();
    if (selectedId && !e.repeat) copyItem(selectedId);
    return;
  }
  // Route actual printable input only. Modifier keys, navigation keys, dead
  // keys and IME composition must keep their native macOS behaviour.
  if (
    !e.metaKey &&
    !e.ctrlKey &&
    !e.isComposing &&
    e.key.length === 1 &&
    !isWritable(document.activeElement)
  ) {
    searchEl.focus();
  }
});

/** How many results a search found, said once typing has paused. */
const COUNT_PAUSE_MS = 400;

function announceCountSoon() {
  clearTimeout(countTimer);
  countTimer = setTimeout(() => {
    const asked = query;
    if (!asked.trim() || phase !== 'ready') return;
    announce(plural('core.count.results', visible.length), {
      stillWanted: () => query === asked,
      count: true,
    });
  }, COUNT_PAUSE_MS);
}

searchEl.addEventListener('input', () => {
  query = searchEl.value;
  render();
  void askForDeepMatches(query);
  announceCountSoon();
});

// A focused row action or filter owns Enter/arrow keys natively. Refresh the
// legend on focus transitions so it never advertises those keys while the
// browser correctly routes them to that control.
window.addEventListener('focusin', syncShortcutBar);
window.addEventListener('focusout', () => queueMicrotask(syncShortcutBar));

// ─── Events from Rust ─────────────────────────────────────────────────────

// The interface language changed (i18n.js already turned the document):
// redraw what the panel words itself — the rows' times and counts, and the
// transforms' names. The user's text is redrawn as it was.
onLanguageChange(() => {
  TRANSFORMS.forEach((t, index) => {
    const el = transformItems[index];
    el.setAttribute('aria-label', t.label);
    el.querySelector('.transform-label').textContent = t.label;
    if (t.example && !Array.isArray(t.example)) el.querySelector('.transform-example').textContent = t.example;
  });
  render();
});

on('raff://changed', () => {
  // A re-copied image heals its row; ask for missing thumbnails again.
  missingThumbs.clear();
  if (!isShown) {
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
  isShown = true;
  query = '';
  searchEl.value = '';
  selectedId = null;
  clearTimeout(countTimer);
  // The strip says itself again to whoever opens the panel now.
  shownStripText = null;
  resetPreview();
  closeTransformMenu({ refocus: false });
  setFilter('all');
  setQuickSlotsVisible(false);
  searchEl.focus();
  // The webview stays live while hidden, so the list is already painted;
  // this only reconciles anything that changed while no event arrived.
  await refresh({ retry: true });
  listEl.scrollTop = 0;
}).catch((err) => diag('listen:failed', err));

// A rack's shortcut while the panel is up (phase 11 registers them): the
// panel is the key window, so a ⌘C sent now would copy from the panel itself.
// Rust leaves the deed to the panel instead, which knows the selected row.
// A held key is one press here too, as in `keydown` (DS-008): should Rust
// send one word per repeat, those that follow each other closely are one.
const RACK_KEY_REPEAT_MS = 400;
let lastRackKey = { key: '', at: 0 };
on('raff://rack-shortcut', (event) => {
  // Phase 11 names the deed `kind` (`hud.rs`, `Event::PanelKey`).
  const { kind: action, n } = event?.payload ?? {};
  if (!isShown) return;
  const key = `${action}:${n}`;
  const at = Date.now();
  const repeat = key === lastRackKey.key && at - lastRackKey.at < RACK_KEY_REPEAT_MS;
  lastRackKey = { key, at };
  if (!repeat) handleRackKey(action, Number(n));
}).catch((err) => diag('listen:failed', err));

// Rust conceals the panel on a paste, a click outside it, the hotkey and the
// menu-bar icon without the page seeing anything but a blur — which also
// happens with the panel still on screen. Rust knows, and says so.
on('panel://hidden', () => {
  diag('event:panel-hidden');
  endListPress();
  cancelRowDrag();
  closeTransformMenu({ refocus: false });
  isShown = false;
}).catch((err) => diag('listen:failed', err));

// Belt-and-suspenders alongside panel://shown: if the panel ever regains
// focus without that IPC event landing (native window activation is a more
// reliable signal than a webview message), this still resyncs the list
// through the same guarded refresh() path — without resetting the search.
window.addEventListener('focus', () => {
  // Native activation is the more reliable signal of the two; if the IPC event
  // was ever missed, this is what puts the panel back on the refresh path.
  isShown = true;
  searchEl.focus();
  forceRepaint();
  refresh();
});

// The native WKWebView page menu is English and offers a technical reload that
// has no place in an Arabic panel. But it is suppressed ONLY over inert areas:
// inside a writable field, or when text is selected, WebKit shows the editing
// menu (cut / copy / paste / select) instead, and that must keep working.
function isWritable(node) {
  // nodeType 1 = element; text nodes are asked via their parent. Checked by
  // nodeType rather than `instanceof Element` so this never depends on a
  // global that only exists inside a browser realm.
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  return !!el?.closest('input, textarea, [contenteditable=""], [contenteditable="true"]');
}

function isIndependentControl(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  const control = el?.closest('button, select, textarea, [role="tab"]');
  return Boolean(control && control !== searchEl);
}

window.addEventListener('contextmenu', (e) => {
  if (isWritable(e.target)) return; // editing menu — leave it alone
  const selection = window.getSelection?.();
  if (selection && !selection.isCollapsed) return; // text is selected → allow copy
  e.preventDefault();
  // The panel has no menu of its own to keep: a right-click on an item opens
  // its preview at once — which carries every action — without selecting it.
  const row = e.target.closest?.('#list .row[data-id]');
  if (row) {
    hoverIntent.cancel();
    requestPreview({ id: row.dataset.id, mode: 'held' });
  }
});

// Anything that escapes every local handler must not leave a silent blank
// window. Only escalate when nothing is on screen — a stray rejection (a
// decorative thumbnail, say) must not tear down a working list.
installGlobalTraps(() => {
  if (phase === 'ready') return;
  phase = 'error';
  render();
});

diag('mount:ok');

refresh({ retry: true }).then(() => {
  forceRepaint();
  searchEl.focus();
});

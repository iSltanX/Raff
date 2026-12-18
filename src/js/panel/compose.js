// «التجميعة» (3.1, features 01 and 25): one model for everything pasted as
// one — whole items picked in the list («الصق معًا») and parts taken from
// several items' previews («أضِف إلى التجميعة»), and the collecting of 06
// (4.1): «ابدأ التجميع», copy in any app while the menu bar counts, then
// «أنهِ التجميع» brings the pieces here, in the order copied, for the review
// — to paste together or send to a queue.
//
// A composition is an ordered list of entries:
//
//   { key, sourceId, kind: 'item' | 'fragment' | 'collected', text, range?, type, sourceApp }
//
// - `text` is a snapshot taken when the entry was added: deleting the item
//   from history, or the item changing, never changes it.
// - Entries live in memory only — nothing here is written to disk — and are
//   gone when the composition is emptied or رفّ restarts.
// - Text only: a picture is left out, and said so, never silently.
//
// The result goes out by `paste_text`: nothing is added to history and no
// item changes. The joins (`joinTexts`) are pure, so the tests hold them in
// both languages.

import { onLanguageChange, plural, t } from '../i18n.js';
import { registry } from '../actions/registry.js';
import { masked, maskedWords, sensitive } from '../presentation/state.js';
import { api, on } from '../store.js';
import { panelEl, searchEl } from './dom.js';
import { announce, errorMessage, showToast } from './feedback.js';
import { openOverlay } from './overlay.js';
import { rackKeyFor, rackName } from './racks.js';
import { queueRacks } from './split.js';
import { ACCESS_TOAST_MS, PIN_TOAST_MS, S, hooks } from './state.js';

/** What the rows carry of a text (Rust's `PREVIEW_MAX_CHARS`). */
const ROW_TEXT_LIMIT = 1000;

// ─── The joins ────────────────────────────────────────────────────────────

/** The five shapes a composition is pasted in, in the order offered. */
export const FORMATS = Object.freeze(['numbered', 'bulleted', 'lines', 'paragraphs', 'custom']);

export const DEFAULT_FORMAT = 'lines';

/** A separator as typed: `\n` is a line break, `\t` a tab, `\\` a backslash. */
export function parseSeparator(raw) {
  return String(raw ?? '').replace(/\\([nt\\])/gu, (_, ch) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : '\\'));
}

/**
 * The texts as one, in `format`. Each text keeps its own lines, tashkeel,
 * digits and direction; only the blank space at its two ends goes, so the
 * join decides the spacing. An empty text is left out. Numbers are written
 * in 123 digits whatever the interface language (i18n contract §3).
 */
export function joinTexts(texts, format = DEFAULT_FORMAT, separator = '') {
  const parts = texts.map((text) => String(text ?? '').trim()).filter((text) => text.length > 0);
  switch (format) {
    case 'numbered':
      return parts.map((text, i) => `${i + 1}. ${text}`).join('\n');
    case 'bulleted':
      return parts.map((text) => `• ${text}`).join('\n');
    case 'paragraphs':
      return parts.join('\n\n');
    case 'custom':
      return parts.join(parseSeparator(separator));
    case 'lines':
    default:
      return parts.join('\n');
  }
}

// ─── The model ────────────────────────────────────────────────────────────

let nextKey = 0;

/** An ordered list of entries, and who to tell when it changes. */
export function createComposition() {
  let entries = [];
  const listeners = new Set();
  const changed = () => {
    for (const listener of [...listeners]) listener(entries);
  };
  return {
    get entries() {
      return entries;
    },
    get size() {
      return entries.length;
    },
    texts() {
      return entries.map((entry) => entry.text);
    },
    /** Adds entries at the end. Returns how many went in. */
    add(...added) {
      const fresh = added
        .filter((entry) => entry && typeof entry.text === 'string' && entry.text.length > 0)
        .map((entry) => Object.freeze({ ...entry, key: `c${++nextKey}` }));
      if (fresh.length === 0) return 0;
      entries = [...entries, ...fresh];
      changed();
      return fresh.length;
    },
    remove(index) {
      if (index < 0 || index >= entries.length) return;
      entries = entries.filter((_, i) => i !== index);
      changed();
    },
    /** Takes out every entry `gone` picks. Returns how many went. */
    removeWhere(gone) {
      const kept = entries.filter((entry) => !gone(entry));
      const count = entries.length - kept.length;
      if (count === 0) return 0;
      entries = kept;
      changed();
      return count;
    },
    move(index, delta) {
      const to = index + delta;
      if (index < 0 || index >= entries.length || to < 0 || to >= entries.length) return false;
      const next = [...entries];
      const [entry] = next.splice(index, 1);
      next.splice(to, 0, entry);
      entries = next;
      changed();
      return true;
    },
    reverse() {
      if (entries.length < 2) return;
      entries = [...entries].reverse();
      changed();
    },
    clear() {
      if (entries.length === 0) return;
      entries = [];
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** An entry for a whole item, its text as it is now. */
export function itemEntry(item, text) {
  return { sourceId: item.id, kind: 'item', text, type: item.type, sourceApp: item.sourceApp ?? null };
}

/** An entry for a part of an item: the text and where it stood in it. */
export function fragmentEntry(item, text, range) {
  return {
    sourceId: item.id,
    kind: 'fragment',
    text,
    range: Object.freeze([range[0], range[1]]),
    type: item.type,
    sourceApp: item.sourceApp ?? null,
  };
}

/** An entry for a piece collected while copying (06): a snapshot of the
 *  copy, not of any row — history may have merged it with an earlier one. */
export function collectedEntry(piece) {
  return {
    sourceId: null,
    kind: 'collected',
    text: piece.text,
    type: piece.type ?? 'text',
    sourceApp: piece.sourceApp || null,
    // From an app kept in memory alone (4.1): a temporary queue alone takes it.
    memory: piece.memory === true,
  };
}

/** The panel's composition: the bar above the racks. */
export const composition = createComposition();

/** Tests only: an empty bar. */
export function resetCompositionForTests() {
  composition.clear();
  collecting = { active: false, count: 0, full: false };
}

/** An item's whole text: the row's, or Rust's when the row carries it cut.
 *  `null` for a picture. */
export async function wholeText(item) {
  if (!item || item.type === 'image') return null;
  if ([...item.text].length <= ROW_TEXT_LIMIT) return item.text;
  return api.getItemText(item.id);
}

/** Entries for `items`, in their order, and how many pictures were left out. */
export async function entriesFor(items) {
  const pictures = items.filter((item) => item.type === 'image').length;
  const texts = await Promise.all(items.filter((item) => item.type !== 'image').map(async (item) => [item, await wholeText(item)]));
  return { entries: texts.map(([item, text]) => itemEntry(item, text)), pictures };
}

// ─── Pasting a text ───────────────────────────────────────────────────────

/** What a `paste_text` answer means to the user, as a row's paste says it. */
export function sayTextPasteOutcome(pasted) {
  if (pasted === true) return;
  if (pasted === 'copiedOverRaff') {
    showToast(t('panel.paste.copiedOverRaff', { keys: '\u2066⌘V\u2069' }), ACCESS_TOAST_MS);
    return;
  }
  showToast(t('panel.paste.copied', { keys: '\u2066⌘V\u2069' }));
}

/** Pastes `text` as typed into the app in front — one at a time, as rows
 *  paste (DS-001). Resolves to whether it was sent. */
export async function pasteText(text, { plain = false } = {}) {
  if (!text || S.pasting) return false;
  S.pasting = true;
  try {
    const pasted = await api.pasteText(text, { plain });
    sayTextPasteOutcome(pasted);
    return true;
  } catch (err) {
    showToast(errorMessage(err), PIN_TOAST_MS, 'error');
    return false;
  } finally {
    S.pasting = false;
  }
}

/** Copies `text`, with nothing added to history. */
export async function copyText(text, doneKey = 'compose.copied') {
  if (!text) return false;
  try {
    await api.copyText(text);
    showToast(t(doneKey));
    return true;
  } catch (err) {
    showToast(errorMessage(err), PIN_TOAST_MS, 'error');
    return false;
  }
}

// ─── What the panel hands this module ─────────────────────────────────────

/**
 * Bound by `installCompose`:
 *   pickedItems()        the items picked in the list, in paste order
 *   clearPicks()         unpicks them
 *   previewSelection()   `{ item, text, start, end }` selected in the
 *                        preview, or null
 *   currentItem()        the item the preview shows, else the selection
 */
let deps = {
  pickedItems: () => [],
  clearPicks: () => {},
  previewSelection: () => null,
  currentItem: () => null,
};

// ─── Adding ───────────────────────────────────────────────────────────────

/**
 * «أضِف إلى التجميعة»: the text selected in the preview if there is some,
 * else the items picked in the list, else the item in hand. A picture is
 * left out, and said so.
 */
export async function addToComposition({ selection = deps.previewSelection(), picked = deps.pickedItems(), item = deps.currentItem() } = {}) {
  if (selection?.text) {
    composition.add(fragmentEntry(selection.item, selection.text, [selection.start, selection.end]));
    announceAdded(1, 0);
    return 1;
  }
  const items = picked.length > 1 ? picked : item ? [item] : [];
  if (items.length === 0) return 0;
  try {
    const { entries, pictures } = await entriesFor(items);
    const added = composition.add(...entries);
    announceAdded(added, pictures);
    if (picked.length > 1 && added > 0) deps.clearPicks();
    return added;
  } catch (err) {
    showToast(errorMessage(err), PIN_TOAST_MS, 'error');
    return 0;
  }
}

function announceAdded(added, pictures) {
  if (added === 0 && pictures > 0) {
    showToast(plural('compose.picturesLeftOut', pictures), PIN_TOAST_MS, 'error');
    return;
  }
  const said = plural('compose.added', added, { total: String(composition.size) });
  if (pictures > 0) showToast(`${said} ${plural('compose.picturesLeftOut', pictures)}`, ACCESS_TOAST_MS);
  else showToast(said);
}

// ─── The bar ──────────────────────────────────────────────────────────────

let barEl = null;
let barTitleEl = null;
let barListEl = null;
let barCollectEl = null;

/** A short line of an entry, for the bar and the review. */
export function entryGlimpse(text, most = 60) {
  const line = String(text).replace(/\s+/gu, ' ').trim();
  return line.length > most ? `${line.slice(0, most)}…` : line;
}

function entrySourceWords(entry) {
  // The app is not content, but only the kind and the count stay (5.1).
  const app = entry.sourceApp && !masked() ? `\u2068${entry.sourceApp}\u2069` : null;
  if (entry.kind === 'collected') return app ? t('compose.source.collectedFrom', { app }) : t('compose.source.collected');
  if (entry.kind === 'fragment') return app ? t('compose.source.fragmentFrom', { app }) : t('compose.source.fragment');
  return app ? t('compose.source.itemFrom', { app }) : t('compose.source.item');
}

function buildBar() {
  barEl = document.createElement('section');
  barEl.className = 'compose-shelf';
  barEl.id = 'compose-shelf';
  barEl.hidden = true;
  barEl.setAttribute('aria-labelledby', 'compose-shelf-title');
  // A press never takes the focus from the search, as the rows' buttons.
  barEl.addEventListener('mousedown', (e) => e.preventDefault());

  const head = document.createElement('div');
  head.className = 'compose-head';
  barTitleEl = document.createElement('span');
  barTitleEl.className = 'compose-title';
  barTitleEl.id = 'compose-shelf-title';
  const paste = document.createElement('button');
  paste.type = 'button';
  paste.tabIndex = -1;
  paste.className = 'compose-btn compose-btn-primary';
  paste.dataset.composeAction = 'paste';
  paste.setAttribute('aria-keyshortcuts', 'Alt+V');
  paste.append(wordsSpan('compose.bar.paste'), keysBdi('⌥V'));
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.tabIndex = -1;
  clear.className = 'compose-btn';
  clear.dataset.composeAction = 'clear';
  clear.append(wordsSpan('compose.bar.clear'));
  head.append(barTitleEl, paste, clear);

  barListEl = document.createElement('ol');
  barListEl.className = 'compose-chips';
  barCollectEl = buildCollectRow();
  barEl.append(barCollectEl, head, barListEl);

  barEl.addEventListener('click', (e) => {
    const button = e.target.closest?.('[data-compose-action]');
    if (!button) return;
    switch (button.dataset.composeAction) {
      case 'paste':
        openReview('composition');
        return;
      case 'clear':
        clearComposition();
        return;
      case 'collect-finish':
        void finishCollecting();
        return;
      case 'collect-cancel':
        void cancelCollecting();
        return;
      case 'remove': {
        const index = Number(button.dataset.index);
        composition.remove(index);
        announce(t('compose.removed', { n: String(index + 1) }));
        return;
      }
    }
  });

  const racks = document.getElementById('rack-shelf');
  if (racks?.parentNode) racks.parentNode.insertBefore(barEl, racks);
  else panelEl.append(barEl);
}

function wordsSpan(key) {
  const span = document.createElement('span');
  span.dataset.i18n = key;
  span.textContent = t(key);
  return span;
}

function keysBdi(keys) {
  const bdi = document.createElement('bdi');
  bdi.className = 'btn-keys';
  bdi.textContent = keys;
  return bdi;
}

function renderBar() {
  if (!barEl) return;
  barEl.hidden = composition.size === 0 && !collecting.active;
  panelEl.classList.toggle('has-compose', !barEl.hidden);
  renderCollectRow();
  barTitleEl.parentNode.hidden = composition.size === 0;
  barTitleEl.textContent = plural('compose.bar.title', composition.size);
  barListEl.replaceChildren(
    ...composition.entries.map((entry, index) => {
      const chip = document.createElement('li');
      chip.className = `compose-chip is-${entry.kind}`;
      chip.title = entrySourceWords(entry);
      const number = document.createElement('span');
      number.className = 'compose-num';
      number.textContent = String(index + 1);
      const text = document.createElement('span');
      text.className = 'compose-chip-text';
      text.dir = 'auto';
      // The user's text: textContent; its kind alone while presenting (5.1).
      text.textContent = masked() ? maskedWords(entry.type) : entryGlimpse(entry.text, 28);
      if (!masked()) sensitive(text);
      const source = document.createElement('span');
      source.className = 'sr-only';
      source.textContent = t('compose.bar.from', { source: entrySourceWords(entry) });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.tabIndex = -1;
      remove.className = 'compose-chip-remove';
      remove.dataset.composeAction = 'remove';
      remove.dataset.index = String(index);
      remove.setAttribute('aria-label', t('compose.bar.remove', { n: String(index + 1) }));
      remove.textContent = '×';
      chip.append(number, text, source, remove);
      return chip;
    })
  );
  // The toasts stand above it: its height, once laid out.
  if (!barEl.hidden) panelEl.style.setProperty('--compose-shelf-height', `${barEl.offsetHeight}px`);
}

/** The bar and an open review again (presentation mode turned, 5.1). */
export function redrawCompose() {
  renderBar();
  if (review) syncReview();
}

export function clearComposition() {
  if (composition.size === 0) return;
  composition.clear();
  announce(t('compose.cleared'));
  showToast(t('compose.cleared'));
}

// ─── Collecting while copying (06) ────────────────────────────────────────

/** What Rust last said of the collection: under way, how many, full. */
let collecting = { active: false, count: 0, full: false };

export function collectingState() {
  return { ...collecting };
}

/** Takes in what Rust said (`raff://collect`, `collect_state`). */
export function syncCollecting(state) {
  const next = { active: state?.active === true, count: Number(state?.count) || 0, full: state?.full === true };
  const changed = next.active !== collecting.active || next.count !== collecting.count || next.full !== collecting.full;
  collecting = next;
  if (changed) renderBar();
}

function buildCollectRow() {
  const row = document.createElement('div');
  row.className = 'compose-head compose-collect';
  row.hidden = true;
  row.setAttribute('role', 'status');
  const words = document.createElement('span');
  words.className = 'compose-title compose-collect-words';
  words.id = 'compose-collect-words';
  const finish = document.createElement('button');
  finish.type = 'button';
  finish.tabIndex = -1;
  finish.className = 'compose-btn compose-btn-primary';
  finish.dataset.composeAction = 'collect-finish';
  finish.append(wordsSpan('compose.collect.finish'));
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.tabIndex = -1;
  cancel.className = 'compose-btn';
  cancel.dataset.composeAction = 'collect-cancel';
  cancel.append(wordsSpan('compose.collect.cancel'));
  row.append(words, finish, cancel);
  return row;
}

function renderCollectRow() {
  if (!barCollectEl) return;
  barCollectEl.hidden = !collecting.active;
  const words = collecting.full ? t('compose.collect.full', { count: String(collecting.count) }) : plural('compose.collect.counting', collecting.count);
  barCollectEl.querySelector('#compose-collect-words').textContent = words;
}

/** The screen locked (`raff://collect-ended`): the collected pieces leave the
 *  panel's memory too, as the collection left Rust's — from the composition
 *  and from a review open on it. */
export function forgetCollected() {
  const gone = composition.removeWhere((entry) => entry.kind === 'collected');
  syncCollecting({ active: false, count: 0 });
  if (gone > 0 && review?.mode === 'composition' && composition.size === 0) closeReview();
  return gone;
}

/** «ابدأ التجميع»: from now on every copy رفّ may keep is collected too. */
export async function startCollecting() {
  try {
    syncCollecting(await api.collectStart());
    showToast(t('compose.collect.started'), ACCESS_TOAST_MS);
    return true;
  } catch (err) {
    showToast(errorMessage(err), PIN_TOAST_MS, 'error');
    return false;
  }
}

/** «أنهِ التجميع»: the pieces join the composition, in the order copied, and
 *  the review opens on it. */
export async function finishCollecting() {
  let pieces;
  try {
    pieces = await api.collectFinish();
  } catch (err) {
    showToast(errorMessage(err), PIN_TOAST_MS, 'error');
    return false;
  }
  syncCollecting({ active: false, count: 0 });
  const added = composition.add(...(pieces ?? []).map(collectedEntry));
  if (added === 0) {
    showToast(t('compose.collect.nothing'));
    return false;
  }
  return openReview('composition');
}

/** «ألغِ التجميع»: the collection alone goes; history keeps its own. */
export async function cancelCollecting() {
  try {
    await api.collectCancel();
  } catch (err) {
    showToast(errorMessage(err), PIN_TOAST_MS, 'error');
    return false;
  }
  syncCollecting({ active: false, count: 0 });
  showToast(t('compose.collect.cancelled'));
  return true;
}

// ─── The review: order and shape, then one paste ──────────────────────────

let reviewEl = null;
let reviewHandle = null;
let review = null; // { mode, list, pictures }
let chosenFormat = DEFAULT_FORMAT;
let chosenSeparator = ' — ';

export function isReviewOpen() {
  return Boolean(reviewHandle && !reviewHandle.closed);
}

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

function buildReview() {
  reviewEl = el('div', 'compose-review', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'compose-review-title' });
  reviewEl.id = 'compose-review';
  // It writes «محجوب» in place of its pieces while presenting (5.1).
  reviewEl.setAttribute('data-presentation-safe', '');
  reviewEl.hidden = true;
  const card = el('div', 'compose-review-card');
  const title = el('h2', 'compose-review-title', { id: 'compose-review-title' });
  const note = el('p', 'compose-review-note', { id: 'compose-review-note' });
  note.hidden = true;
  const list = el('ol', 'compose-review-list', { id: 'compose-review-list', 'aria-labelledby': 'compose-review-title' });
  const tools = el('div', 'compose-review-tools');
  const reverse = el('button', 'compose-btn', { type: 'button', 'data-review': 'reverse' });
  reverse.append(wordsSpan('compose.review.reverse'));
  tools.append(reverse);

  const formats = el('fieldset', 'compose-formats');
  const legend = el('legend', 'compose-formats-legend');
  legend.dataset.i18n = 'compose.review.format';
  legend.textContent = t('compose.review.format');
  formats.append(legend);
  for (const format of FORMATS) {
    const label = el('label', 'compose-format');
    const radio = el('input', '', { type: 'radio', name: 'compose-format', value: format });
    label.append(radio, wordsSpan(`compose.format.${format}`));
    formats.append(label);
  }
  const separator = el('input', 'text-input compose-separator', {
    type: 'text',
    id: 'compose-separator',
    dir: 'auto',
    autocomplete: 'off',
    spellcheck: 'false',
    'data-i18n-attrs': 'aria-label=compose.review.separator;placeholder=compose.review.separatorHint',
    'aria-label': t('compose.review.separator'),
    placeholder: t('compose.review.separatorHint'),
  });
  formats.append(separator);

  const outLabel = el('div', 'compose-review-out-label', { id: 'compose-review-out-label' });
  outLabel.dataset.i18n = 'compose.review.result';
  outLabel.textContent = t('compose.review.result');
  const out = el('pre', 'compose-review-out', { id: 'compose-review-out', dir: 'auto', 'aria-labelledby': 'compose-review-out-label' });

  const actions = el('div', 'compose-review-actions');
  const paste = el('button', 'compose-btn compose-btn-primary', { type: 'button', 'data-review': 'paste', 'aria-keyshortcuts': 'Meta+Enter' });
  paste.append(wordsSpan('compose.review.paste'), keysBdi('⌘↵'));
  const copy = el('button', 'compose-btn', { type: 'button', 'data-review': 'copy' });
  copy.append(wordsSpan('compose.review.copy'));
  const cancel = el('button', 'compose-btn', { type: 'button', 'data-review': 'cancel', 'aria-keyshortcuts': 'Escape' });
  cancel.append(wordsSpan('compose.review.cancel'), keysBdi('esc'));
  // «أرسل إلى طابور» (06): each entry one value of a queue rack.
  const queueSelect = el('select', 'select compose-queue-select', {
    id: 'compose-queue-select',
    'data-i18n-attrs': 'aria-label=compose.queue.choose',
    'aria-label': t('compose.queue.choose'),
  });
  const queue = el('button', 'compose-btn', { type: 'button', 'data-review': 'queue', id: 'compose-queue-send' });
  queue.append(wordsSpan('compose.queue.send'));
  actions.append(paste, copy, queueSelect, queue, cancel);

  card.append(title, note, list, tools, formats, outLabel, out, actions);
  reviewEl.append(card);
  panelEl.append(reviewEl);

  reviewEl.addEventListener('click', (e) => {
    const button = e.target.closest?.('[data-review]');
    if (!button || !review) return;
    const index = Number(button.dataset.index);
    switch (button.dataset.review) {
      case 'up':
      case 'down':
        moveInReview(index, button.dataset.review === 'up' ? -1 : 1);
        return;
      case 'remove':
        review.list.remove(index);
        if (review.list.size === 0) closeReview();
        else focusReviewEntry(Math.min(index, review.list.size - 1), 'remove');
        return;
      case 'reverse':
        review.list.reverse();
        announce(t('compose.review.reversed'));
        return;
      case 'paste':
        void finishReview('paste');
        return;
      case 'copy':
        void finishReview('copy');
        return;
      case 'queue':
        void sendToQueue();
        return;
      case 'cancel':
        closeReview();
        return;
    }
  });
  reviewEl.addEventListener('change', (e) => {
    if (e.target.name === 'compose-format') {
      chosenFormat = e.target.value;
      syncReview();
    }
  });
  separator.addEventListener('input', () => {
    chosenSeparator = separator.value;
    if (chosenFormat !== 'custom') {
      chosenFormat = 'custom';
      const radio = reviewEl.querySelector('input[value="custom"]');
      if (radio) radio.checked = true;
    }
    syncReview();
  });
}

function moveInReview(index, delta) {
  if (review.list.move(index, delta)) {
    announce(t('compose.review.moved', { n: String(index + delta + 1) }));
    focusReviewEntry(index + delta, delta < 0 ? 'up' : 'down');
  }
}

function focusReviewEntry(index, kind) {
  const row = reviewEl.querySelectorAll('.compose-review-entry')[index];
  const button = row?.querySelector(`[data-review="${kind}"]:not(:disabled)`) ?? row?.querySelector('[data-review]:not(:disabled)');
  button?.focus({ preventScroll: true });
}

/** The text the review would paste now. */
export function reviewResult() {
  return review ? joinTexts(review.list.texts(), chosenFormat, chosenSeparator) : '';
}

function syncReview() {
  if (!review) return;
  const titleEl = reviewEl.querySelector('#compose-review-title');
  titleEl.textContent = t(review.mode === 'picks' ? 'compose.review.titlePicks' : 'compose.review.titleComposition');
  const note = reviewEl.querySelector('#compose-review-note');
  note.hidden = review.pictures === 0;
  note.textContent = review.pictures > 0 ? plural('compose.picturesLeftOut', review.pictures) : '';
  const list = reviewEl.querySelector('#compose-review-list');
  const last = review.list.size - 1;
  list.replaceChildren(
    ...review.list.entries.map((entry, index) => {
      const row = el('li', `compose-review-entry is-${entry.kind}`);
      const number = el('span', 'compose-num', { 'aria-hidden': 'true' });
      number.textContent = String(index + 1);
      const body = el('div', 'compose-review-entry-body');
      const text = el('span', 'compose-review-entry-text', { dir: 'auto' });
      text.textContent = masked() ? maskedWords(entry.type) : entryGlimpse(entry.text);
      if (!masked()) sensitive(text);
      const source = el('span', 'compose-review-entry-source');
      source.textContent = entrySourceWords(entry);
      body.append(text, source);
      const position = { n: String(index + 1) };
      const up = el('button', 'compose-icon-btn', { type: 'button', 'data-review': 'up', 'data-index': String(index), 'aria-label': t('compose.review.up', position), 'aria-keyshortcuts': 'Alt+ArrowUp' });
      up.textContent = '↑';
      up.disabled = index === 0;
      const down = el('button', 'compose-icon-btn', { type: 'button', 'data-review': 'down', 'data-index': String(index), 'aria-label': t('compose.review.down', position), 'aria-keyshortcuts': 'Alt+ArrowDown' });
      down.textContent = '↓';
      down.disabled = index === last;
      const remove = el('button', 'compose-icon-btn', { type: 'button', 'data-review': 'remove', 'data-index': String(index), 'aria-label': t('compose.review.remove', position) });
      remove.textContent = '×';
      row.append(number, body, up, down, remove);
      return row;
    })
  );
  for (const radio of reviewEl.querySelectorAll('input[name="compose-format"]')) radio.checked = radio.value === chosenFormat;
  const separator = reviewEl.querySelector('#compose-separator');
  if (separator.value !== chosenSeparator) separator.value = chosenSeparator;
  syncQueueChoice();
  const out = reviewEl.querySelector('#compose-review-out');
  // Shown only: what is pasted and copied is the text itself.
  out.textContent = masked() ? t('presentation.masked.result') : reviewResult();
  if (masked()) out.removeAttribute('data-sensitive');
  else sensitive(out);
}

/**
 * Opens the review on the items picked in the list (`'picks'`, «الصق معًا»)
 * or on the composition (`'composition'`, «الصق التجميعة»). Resolves to
 * whether it opened.
 */
export async function openReview(mode) {
  if (isReviewOpen() || hooks.actionMenu?.isOpen?.()) return false;
  let list;
  let pictures = 0;
  if (mode === 'picks') {
    const picked = deps.pickedItems();
    if (picked.length < 2) return false;
    let found;
    try {
      found = await entriesFor(picked);
    } catch (err) {
      showToast(errorMessage(err), PIN_TOAST_MS, 'error');
      return false;
    }
    pictures = found.pictures;
    if (found.entries.length === 0) {
      showToast(plural('compose.picturesLeftOut', pictures), PIN_TOAST_MS, 'error');
      return false;
    }
    list = createComposition();
    list.add(...found.entries);
  } else {
    if (composition.size === 0) {
      showToast(t('compose.empty'));
      return false;
    }
    list = composition;
  }
  if (!reviewEl) buildReview();
  const unsubscribe = list.subscribe(() => syncReview());
  review = { mode, list, pictures, unsubscribe };
  syncReview();
  reviewHandle = openOverlay(reviewEl, {
    returnFocus: searchEl,
    fallbackFocus: searchEl,
    onClose: () => {
      review?.unsubscribe();
      review = null;
    },
  });
  const first = reviewEl.querySelector('[data-review="paste"]');
  first?.focus({ preventScroll: true });
  announce(
    t('compose.review.opened', {
      count: plural('compose.review.count', list.size),
    })
  );
  return true;
}

export function closeReview() {
  reviewHandle?.close();
  reviewHandle = null;
}

/** The queue racks the review offers, the chosen one kept while it lasts. */
function syncQueueChoice() {
  const send = reviewEl.querySelector('#compose-queue-send');
  const select = reviewEl.querySelector('#compose-queue-select');
  let queues = [];
  try {
    queues = queueRacks();
  } catch {
    queues = [];
  }
  send.hidden = queues.length === 0;
  select.hidden = queues.length === 0;
  const chosen = select.value;
  select.replaceChildren(
    ...queues.map((rack) => {
      const option = document.createElement('option');
      option.value = String(rack.n);
      option.textContent = rackName(rack.n);
      return option;
    })
  );
  if (queues.some((rack) => String(rack.n) === chosen)) select.value = chosen;
}

/** The entries, each one value, added to the chosen queue all together or
 *  not at all (`add_to_queue`). Nothing enters history. */
export async function sendToQueue(n = Number(reviewEl?.querySelector('#compose-queue-select')?.value)) {
  if (!review || !Number.isInteger(n) || n < 1) return false;
  const entries = review.list.entries.filter((entry) => String(entry.text).trim().length > 0);
  const values = entries.map((entry) => String(entry.text).trim());
  if (values.length === 0) return false;
  const mode = review.mode;
  // Rust asks the rows they came from whether they are kept in memory alone.
  const from = [...new Set(entries.map((entry) => entry.sourceId).filter(Boolean))];
  const memory = entries.some((entry) => entry.memory === true);
  try {
    await api.addToQueue(n, values, null, { from, memory });
  } catch (err) {
    const code = String(err);
    const words =
      code === 'raff/memory-only-rack'
        ? t('compose.queue.memoryOnly', { rack: rackName(n) })
        : code === 'raff/queue-room' || code === 'raff/queue-full' || code === 'raff/batch-invalid'
          ? t('compose.queue.noRoom', { rack: rackName(n), count: String(values.length) })
          : errorMessage(err);
    showToast(words, ACCESS_TOAST_MS, 'error');
    return false;
  }
  closeReview();
  showToast(plural('compose.queue.sent', values.length, { rack: rackName(n) }));
  if (mode === 'composition') composition.clear();
  else deps.clearPicks();
  return true;
}

async function finishReview(how) {
  if (!review) return;
  const text = reviewResult();
  const mode = review.mode;
  closeReview();
  const done = how === 'copy' ? await copyText(text) : await pasteText(text);
  if (done && mode === 'picks') deps.clearPicks();
}

/** Tab stays inside the review while it is open. */
function trapTab(e) {
  const focusables = [...reviewEl.querySelectorAll('button:not(:disabled), input, select')].filter(
    (node) => !node.hidden && !(node.type === 'radio' && !node.checked)
  );
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables.at(-1);
  const at = focusables.indexOf(document.activeElement);
  if (e.shiftKey && (at <= 0)) {
    e.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!e.shiftKey && (at === -1 || at === focusables.length - 1)) {
    e.preventDefault();
    first.focus({ preventScroll: true });
  }
}

function reviewKey(e) {
  // Nothing behind the review hears its keys: they are the review's.
  e.stopImmediatePropagation();
  if (e.key === 'Escape') {
    e.preventDefault();
    closeReview();
    return;
  }
  if (e.key === 'Tab') {
    trapTab(e);
    return;
  }
  if (e.key === 'Enter' && !e.isComposing) {
    const onButton = e.target?.closest?.('button');
    // ⌘↵ pastes from anywhere; ↵ alone presses the button it is on.
    if (e.metaKey || !onButton) {
      e.preventDefault();
      if (!e.repeat) void finishReview('paste');
    }
    return;
  }
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey && !e.metaKey && !e.ctrlKey) {
    const at = e.target?.closest?.('[data-index]');
    if (!at) return;
    e.preventDefault();
    if (!e.repeat) moveInReview(Number(at.dataset.index), e.key === 'ArrowUp' ? -1 : 1);
  }
}

// ─── Keys ─────────────────────────────────────────────────────────────────

/** ⌥A: add. ⌥V: paste the composition. By the key's place, as ⌥P and ⌥L. */
export const COMPOSE_KEYS = Object.freeze({
  add: { code: 'KeyA', label: '⌥A', aria: 'Alt+A' },
  paste: { code: 'KeyV', label: '⌥V', aria: 'Alt+V' },
  together: { label: '⇧↵', aria: 'Shift+Enter' },
});

const altOnly = (e) => e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;

function composeKey(e) {
  if (isReviewOpen()) {
    reviewKey(e);
    return;
  }
  if (hooks.actionMenu?.isOpen?.() || e.isComposing) return;
  // A rack's shortcut is the rack's, whatever else it would be (keys.js).
  if (rackKeyFor(e)) return;
  if (altOnly(e) && e.code === COMPOSE_KEYS.add.code) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) void addToComposition();
    return;
  }
  if (altOnly(e) && e.code === COMPOSE_KEYS.paste.code) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) void openReview('composition');
    return;
  }
  // ↵ with several items picked pastes them together, after the review; ⇧↵
  // says so on purpose. One item, or none, and ↵ is what it always was.
  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && deps.pickedItems().length > 1) {
    const control = e.target?.closest?.('button, select, textarea, [role="tab"]');
    if (control && control !== searchEl) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) void openReview('picks');
  }
}

// ─── The actions, in the registry ─────────────────────────────────────────

function registerComposeActions(target) {
  target.registerAction({
    id: 'compose:together',
    group: 'compose',
    label: 'compose.action.together',
    keys: COMPOSE_KEYS.together,
    applies: () => deps.pickedItems().length > 1,
    run: () => openReview('picks'),
  });
  target.registerAction({
    id: 'compose:add',
    group: 'compose',
    label: (ctx) =>
      t(ctx?.selection || deps.previewSelection() ? 'compose.action.addSelection' : deps.pickedItems().length > 1 ? 'compose.action.addPicked' : 'compose.action.add'),
    keys: { label: COMPOSE_KEYS.add.label, aria: COMPOSE_KEYS.add.aria },
    applies: (ctx) => Boolean(ctx?.selection) || deps.pickedItems().length > 1 || (ctx?.item ? ctx.item.type !== 'image' : false),
    run: (ctx) =>
      addToComposition({
        selection: deps.previewSelection() ?? (ctx?.selection && ctx.item ? selectionFromText(ctx.item, ctx.selection) : null),
        item: ctx?.item ?? deps.currentItem(),
      }),
  });
  target.registerAction({
    id: 'compose:paste',
    group: 'compose',
    label: 'compose.action.paste',
    keys: { label: COMPOSE_KEYS.paste.label, aria: COMPOSE_KEYS.paste.aria },
    applies: () => composition.size > 0,
    run: () => openReview('composition'),
  });
  target.registerAction({
    id: 'compose:collect-start',
    group: 'compose',
    label: 'compose.action.collectStart',
    applies: () => !collecting.active,
    run: () => startCollecting(),
  });
  target.registerAction({
    id: 'compose:collect-finish',
    group: 'compose',
    label: 'compose.action.collectFinish',
    applies: () => collecting.active,
    run: () => finishCollecting(),
  });
  target.registerAction({
    id: 'compose:collect-cancel',
    group: 'compose',
    label: 'compose.action.collectCancel',
    applies: () => collecting.active,
    run: () => cancelCollecting(),
  });
  target.registerAction({
    id: 'compose:clear',
    group: 'compose',
    label: 'compose.action.clear',
    applies: () => composition.size > 0,
    run: () => clearComposition(),
  });
}

/** A selection the menu was handed as text alone: where it first stands. */
function selectionFromText(item, text) {
  const at = Math.max(0, item.text.indexOf(text));
  return { item, text, start: at, end: at + text.length };
}

let installed = false;

/** Once, from the preview's install: the bar, the review, the keys and the
 *  actions. */
export function installCompose(bound = {}) {
  deps = { ...deps, ...bound };
  if (installed) return;
  installed = true;
  if (!document.querySelector('link[data-compose-css]')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('../../css/compose.css', import.meta.url).href;
    link.dataset.composeCss = '';
    document.head.append(link);
  }
  buildBar();
  composition.subscribe(renderBar);
  renderBar();
  registerComposeActions(registry);
  window.addEventListener('keydown', composeKey, true);
  // The collection lives in Rust; the bar follows what it says.
  void Promise.resolve(on('raff://collect', (event) => syncCollecting(event?.payload))).catch(() => {});
  void Promise.resolve(on('raff://collect-ended', () => forgetCollected())).catch(() => {});
  void Promise.resolve()
    .then(() => api.collectState())
    .then(syncCollecting)
    .catch(() => {});
  onLanguageChange(() => {
    renderBar();
    syncReview();
  });
}

// The list (2.1): the rows, the day panels, the selection and the filters,
// the states a list can be in, and the thumbnails it asks for.

import { diag } from '../diag.js';
import { plural, t } from '../i18n.js';
import { ALERT, IMAGE, MOVE_DOWN, MOVE_UP, PIN, PIN_TOGGLE, SEARCH, TRASH, contentTypeIcon, createIcon } from '../icons.js';
import { dayBucket, filterItems, highlightRanges, parseQuery, timeAgo } from '../logic.js';
import { toggleReveal } from '../presentation/index.js';
import { conceal, masked, maskedWords, presenting, revealedId, sensitive } from '../presentation/state.js';
import { api } from '../store.js';
import { filtersEl, listEl, searchClearEl, searchEl } from './dom.js';
import { announce, deliverFeedback, enqueueMutation, errorMessage } from './feedback.js';
import { isReviewOpen } from './compose.js';
import { QUICK_SLOTS, isIndependentControl, nextArrow, syncShortcutBar } from './keys.js';
import { installPresentation } from './presentation.js';
import { requestPreview } from './preview.js';
import { deepMatches } from './search.js';
import { PIN_TOAST_MS, S, hooks } from './state.js';
import { USED, byRank, dismiss, emptyWords, installUsage, isSuggested, noteShown, reloadUsage } from './usage.js';

/** `get_racks` as last read (phase 9): `{ enabled, racks: [{ n, item }] }`,
 *  or null when it could not be read — then no chips, and the mark. */
export const thumbs = new Map(); // item id → data URL, for the items still in the state

// Item id → why it has no picture, until the next refresh: 'missing' (the file
// is gone) or 'too-large' (it is there and still pastes, but has no thumbnail
// and is too large to send to the panel).
export const missingThumbs = new Map();

export const UNAVAILABLE_KEYS = { missing: 'panel.thumb.missing', 'too-large': 'panel.thumb.tooLarge' };

export const unavailableWords = (reason) => t(UNAVAILABLE_KEYS[reason]);

export const UNAVAILABLE_CLASS = { missing: 'is-image-missing', 'too-large': 'is-preview-unavailable' };

/** Rust's answer for a picture that is there but too large to send. */
export const PREVIEW_TOO_LARGE = 'raff/preview-too-large';

export const unavailableNote = (id) => unavailableWords(missingThumbs.get(id) ?? 'missing');

// ─── Rendering ────────────────────────────────────────────────────────────

/**
 * The search field keeps DOM focus so typing always remains instant. It is a
 * combobox whose active descendant points into this listbox; visual
 * selection, aria-selected, and the announced option therefore stay as one
 * state. An option holds no control (phase 7): the row's hover buttons are
 * the mouse's, and the keyboard's are ⌥P, ⌘⌫, ⌥↑↓ and the preview.
 */
export function setListStructure(hasOptions) {
  listEl.removeAttribute('aria-live');
  listEl.removeAttribute('aria-atomic');
  listEl.removeAttribute('aria-rowcount');
  if (hasOptions) {
    listEl.setAttribute('role', 'listbox');
    listEl.setAttribute('aria-label', t('panel.list.label'));
  } else {
    // Loading and empty/error views are status content, so expose the
    // container as a labelled region instead of an empty listbox.
    listEl.setAttribute('role', 'region');
    listEl.setAttribute('aria-label', t('panel.list.statusLabel'));
  }
}

export function syncActiveOption() {
  const selected = listEl.querySelector('.row.selected[role="option"]');
  if (selected) searchEl.setAttribute('aria-activedescendant', selected.id);
  else searchEl.removeAttribute('aria-activedescendant');
  // Expanded is whether the listbox has options to move into, selected or
  // not (audit 021 ج2).
  const hasRows = Boolean(listEl.querySelector('.row[role="option"][data-id]'));
  searchEl.setAttribute('aria-expanded', String(hasRows));
}

/** Writes `text` into `parent` with each range in `ranges` inside a <mark>:
 *  text nodes only, so copied content never becomes markup. */
export function appendMarked(parent, text, ranges) {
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
export const MARK_REACH = 400;

export const MARK_MOST = 24;

/** A phrase match, if any, marked in `text` (the search's own fold). */
export function appendText(parent, text, phrase) {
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
export function linkParts(text) {
  const match = /^https?:\/\/([^\s/?#]+)(\S*)$/iu.exec(String(text ?? '').trim());
  if (!match) return null;
  return { host: match[1], rest: match[2] === '/' ? '' : match[2] };
}

export const BRAND = Symbol('brand-mark');

// The word without its shadda — the copy mark — when nothing is arriving
// (the mark «المدّ», canvas «رفّ — الهوية», board F-Mark).
export const BRAND_OFF = Symbol('brand-mark-off');

export function stateView(art, title, sub, extraClass = '', action = null) {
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
export function loadingView() {
  const view = document.createElement('div');
  view.className = 'loading-state';

  const status = document.createElement('span');
  status.className = 'sr-only';
  status.setAttribute('role', 'status');
  status.textContent = t('panel.loading');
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
export function failureView() {
  const view = stateView(
    ALERT,
    t('panel.failure.title'),
    t('panel.failure.sub'),
    'is-failure'
  );
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'btn';
  action.id = 'failure-reload';
  action.textContent = t('panel.failure.reload');
  action.addEventListener('click', () => hooks.hardReload('failure-view'));
  const hint = document.createElement('div');
  hint.className = 'state-hint';
  hint.textContent = t('panel.failure.or', { keys: '\u2066⌘R\u2069' });
  view.append(action, hint);
  return view;
}

export function textScriptClass(value) {
  const text = String(value || '');
  const hasArabic = /[\u0600-\u06ff]/.test(text);
  const hasLatin = /[A-Za-z]/.test(text);
  if (hasArabic && hasLatin) return 'is-mixed';
  if (hasLatin) return 'is-latin';
  return 'is-arabic';
}

/** The part of `ranges` inside [from, to), counted from `from`. */
export function sliceRanges(ranges, from, to) {
  return ranges
    .filter(([start, end]) => end > from && start < to)
    .map(([start, end]) => [Math.max(start, from) - from, Math.min(end, to) - from]);
}

/** The row's content: a link's host and the rest, code, text, or a picture
 *  with its size. Marks what the search matched. */
export function buildContent(row, item, phrase) {
  if (masked(item.id)) {
    // While presenting (5.1): the kind, and nothing of what it holds.
    const hidden = document.createElement('span');
    hidden.className = item.type === 'image' ? 'preview-media is-masked' : 'preview-title is-masked';
    hidden.textContent = maskedWords(item.type);
    return hidden;
  }
  if (item.type === 'image') {
    const media = document.createElement('span');
    media.className = 'preview-media';
    sensitive(media, item.id);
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
  sensitive(title, item.id);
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
export function sourceRanges(source, phrase, apps) {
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
export function buildMeta(item, phrase, apps) {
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
  if (item.sourceApp && !masked(item.id)) {
    const source = document.createElement('span');
    source.className = 'row-source';
    sensitive(source, item.id);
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

export function buildRow(item, index, phrase = '', apps = []) {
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
  markPick(row, item.id);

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
  if (item.isPinned && item.label && !masked(item.id)) {
    const column = document.createElement('div');
    column.className = 'row-text';
    const name = document.createElement('div');
    name.className = 'row-label';
    name.dir = 'auto';
    sensitive(name, item.id);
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
    hooks.togglePinItem(item.id, { restoreFocus: document.activeElement === pinBtn });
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
    hooks.deleteItem(item.id, { restoreFocus: document.activeElement === deleteBtn });
  });
  actions.append(pinBtn, deleteBtn);
  if (presenting()) {
    // Four actions float over the row's end: reserve their room.
    row.classList.add('has-reorder');
    const revealBtn = document.createElement('button');
    revealBtn.type = 'button';
    revealBtn.tabIndex = -1;
    revealBtn.className = 'row-action reveal-btn';
    const shown = revealedId() === item.id;
    revealBtn.textContent = t(shown ? 'presentation.hide.short' : 'presentation.reveal.short');
    revealBtn.title = t(shown ? 'presentation.hide' : 'presentation.reveal');
    revealBtn.setAttribute('aria-label', revealBtn.title);
    revealBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setSelection(item.id);
      toggleReveal(item.id);
    });
    actions.prepend(revealBtn);
  }

  // A suggestion can be ignored where it is suggested (4.2).
  if (S.filter === USED) {
    row.classList.add('has-reorder', 'is-suggested');
    const ignore = document.createElement('button');
    ignore.type = 'button';
    ignore.tabIndex = -1;
    ignore.className = 'row-action dismiss-btn';
    ignore.textContent = t('usage.dismissShort');
    ignore.title = t('usage.dismiss');
    ignore.setAttribute('aria-label', t('usage.dismiss'));
    ignore.addEventListener('click', (e) => {
      e.stopPropagation();
      void dismiss(item.id);
    });
    actions.prepend(ignore);
  }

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
  row.addEventListener('click', (e) => clickRow(e, item.id));

  // The action cluster is an overlay (see .row-actions), so a resting row
  // reserves no empty block for it.
  row.append(...parts, actions);
  return row;
}

/** An image's thumbnail, loaded when it comes into view. */
export function buildThumb(row, item) {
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

export function buildCard(row, item, index) {
  row.classList.add('is-card');
  // posinset/setsize are set by buildRow before it hands the card over.
  const media = document.createElement('div');
  media.className = 'card-media';
  const missing = document.createElement('span');
  missing.className = 'preview-missing';
  missing.textContent = unavailableNote(item.id);
  if (masked(item.id)) {
    const hidden = document.createElement('span');
    hidden.className = 'is-masked';
    hidden.textContent = maskedWords(item.type);
    media.append(hidden);
  } else {
    sensitive(media, item.id);
    media.append(buildThumb(row, item), missing);
  }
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
  if (item.isPinned && item.label && !masked(item.id)) {
    name = document.createElement('div');
    name.className = 'card-label';
    name.dir = 'auto';
    sensitive(name, item.id);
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
  if (item.sourceApp && !masked(item.id)) {
    const source = document.createElement('span');
    source.className = 'sr-only';
    sensitive(source, item.id);
    source.textContent = t('panel.row.from', { app: item.sourceApp });
    foot.append(source);
  }

  row.addEventListener('click', (e) => clickRow(e, item.id));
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

/** The Images filter draws pictures as cards in a grid of three (Figma Item
 *  Card 35:301): the picture, then its time and kind. The same row in every
 *  other respect — selection, click, ⌘1–9, the accessible list. No buttons
 *  on a card; its actions are the keyboard's and the preview's. */
export function isGrid() {
  return S.filter === 'image';
}

/** The designed type filters, backed by the item's own kind + pin flag. */
/** The pinned shelf in the order the user arranged it — the whole shelf, not
 *  whatever a search has narrowed the view to, because that is what the
 *  backend checks the reorder against. */
export function pinnedShelfIds() {
  return [...S.state.pinned]
    .sort((a, b) => pinnedRank(a) - pinnedRank(b))
    .map((item) => item.id);
}

export const pinnedRank = (item) => item.pinnedOrder ?? Number.MAX_SAFE_INTEGER;

export function moveButton(id, delta, icon, className, label, disabled) {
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
export function movePinned(id, delta) {
  const ids = pinnedShelfIds();
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return;
  [ids[from], ids[to]] = [ids[to], ids[from]];

  // Painted before the round trip, like every other row action here; the
  // authoritative refresh below is what settles it.
  ids.forEach((pinnedId, order) => {
    const item = S.state.pinned.find((candidate) => candidate.id === pinnedId);
    if (item) item.pinnedOrder = order;
  });
  render();
  // Where it went, in words: the keys move it with the focus in search.
  announce(t('panel.row.moved', { position: to + 1, total: ids.length }));

  enqueueMutation(async () => {
    try {
      await api.reorderPinned(ids);
      await hooks.refresh();
    } catch (err) {
      await hooks.refresh();
      // Through the one lane: drawn over a delete's receipt it would clear
      // the receipt's timer and leave that delete pending (audit 010).
      deliverFeedback(errorMessage(err), { duration: PIN_TOAST_MS, kind: 'error' });
    }
  });
}

/** ⌥↑ and ⌥↓ move the selected pinned item, where the shelf is arranged:
 *  the keys' way to what the move buttons do on hover. */
export function canReorderByKeys() {
  if (S.filter !== 'pinned' || !S.selectedId) return false;
  return Boolean(S.visible.find((item) => item.id === S.selectedId)?.isPinned);
}

export function matchesFilter(item) {
  switch (S.filter) {
    case 'text':
      return item.type === 'text' || item.type === 'code';
    case 'link':
      return item.type === 'link';
    case 'image':
      return item.type === 'image';
    case 'pinned':
      return item.isPinned;
    case USED:
      return isSuggested(item.id);
    default:
      return true;
  }
}

export function renderList() {
  resetThumbRequests();
  if (S.phase === 'loading') {
    listEl.setAttribute('aria-busy', 'true');
    setListStructure(false);
    listEl.replaceChildren(loadingView());
    S.visible = [];
    syncActiveOption();
    syncChrome();
    return;
  }
  listEl.setAttribute('aria-busy', 'false');
  if (S.phase === 'error') {
    setListStructure(false);
    listEl.replaceChildren(failureView());
    S.visible = [];
    syncActiveOption();
    syncChrome();
    return;
  }

  // One timeline, newest first, with pinned items marked in place — now in
  // day panels «اليوم» «أمس» «أقدم» (report §7.1). ⌘1 stays the newest copy.
  // The مثبّت segment is how you isolate the pinned, in the order you gave.
  const all = [...S.state.pinned, ...S.state.history].sort((a, b) => b.createdAt - a.createdAt);
  prunePicks(all);
  const deepIds = deepMatches.query === S.query ? deepMatches.ids : null;
  S.visible = filterItems(all, S.query, deepIds).filter(matchesFilter);
  if (S.filter === 'pinned') {
    // The one view where the pinned items stand as a group: theirs to order.
    S.visible = [...S.visible].sort((a, b) => pinnedRank(a) - pinnedRank(b));
  } else if (S.filter === USED) {
    // «الأكثر استخدامًا» (4.2): ranked, the history's order untouched.
    S.visible = byRank(S.visible);
    noteShown();
  }

  const selectionIsVisible = S.visible.some((item) => item.id === S.selectedId);
  if (S.query && !selectionIsVisible) {
    // Search is a choose-from-results mode: its documented Enter action needs
    // one active result. Outside search, `null` is an intentional idle state
    // whose footer offers only Search and Settings.
    S.selectedId = S.visible[0]?.id ?? null;
  } else if (S.selectedId !== null && !selectionIsVisible) {
    S.selectedId = null;
  }

  // The selection left the revealed item by a search or a filter (5.1).
  if (revealedId() !== null && revealedId() !== S.selectedId) conceal({ quiet: true });
  listEl.replaceChildren();
  listEl.classList.toggle('is-grid', isGrid() && S.visible.length > 0);
  syncChrome();

  if (S.visible.length === 0) {
    setListStructure(false);
    syncActiveOption();
    if (S.query.trim()) {
      // A search glass (Figma 40:1823); the shelf illustration belongs
      // exclusively to a genuinely empty collection. It names what was
      // searched, isolated, and teaches the two narrowing words.
      const asked = S.query.trim();
      const shown = asked.length > 40 ? `${asked.slice(0, 40)}…` : asked;
      listEl.append(
        stateView(
          SEARCH,
          t('panel.empty.noMatch.title', { query: `\u2068${shown}\u2069` }),
          t('panel.empty.noMatch.sub'),
          'is-no-results'
        )
      );
    } else if (S.filter === USED) {
      const { title, sub } = emptyWords();
      listEl.append(stateView(SEARCH, title, sub, 'is-no-results'));
    } else if (S.filter !== 'all') {
      listEl.append(
        stateView(SEARCH, t('panel.empty.filter.title'), t('panel.empty.filter.sub'), 'is-no-results')
      );
    } else if (S.state.unreadableLayer) {
      // The list is empty because a layer did not parse, not because nothing
      // was ever saved. Saying «سجلّك فارغ» here would report the user's clips
      // as gone, which is the opposite of what happened.
      listEl.append(
        stateView(
          ALERT,
          t('panel.empty.unreadable.title'),
          t('panel.empty.unreadable.sub'),
          'is-unreadable'
        )
      );
    } else if (hooks.captureStatus()?.blocking) {
      // Empty AND not saving: «سيظهر هنا فورًا» would be a promise رفّ is not
      // keeping right now. The strip above names the cause; the way back is
      // here as well, under the word with no shadda.
      const { action } = hooks.captureStatus();
      listEl.append(
        stateView(
          BRAND_OFF,
          t('panel.empty.title'),
          t('panel.empty.captureOff.sub'),
          '',
          action && { label: action.stateLabel ?? action.label, run: action.run }
        )
      );
    } else {
      // Genuinely nothing saved yet — never shown for a failed fetch. «الرفّ»
      // names one of the racks now, so the history is «سجلّك» (report §7.4).
      listEl.append(
        stateView(BRAND, t('panel.empty.title'), t('panel.empty.sub'))
      );
    }
    return;
  }

  setListStructure(true);
  const { text: phrase, sources: apps } = parseQuery(S.query);
  const fragment = document.createDocumentFragment();
  // The «مثبّت» filter is arranged, not dated, and the images grid would
  // lose its three columns to a heading: neither has day panels, and nor
  // does «الأكثر استخدامًا», ordered by use.
  const panels = !isGrid() && S.filter !== 'pinned' && S.filter !== USED;
  let panel = null;
  let panelKey = null;
  S.visible.forEach((item, index) => {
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
  if (S.query.trim()) {
    // For the eye: where the results end. A listbox owns options, so it is
    // hidden from the accessibility tree; the count is announced instead.
    const end = document.createElement('div');
    end.className = 'results-end';
    end.setAttribute('aria-hidden', 'true');
    // Isolated: a Latin query must not reorder the Arabic around it.
    end.textContent = t('panel.results.end', { query: `\u2068${S.query.trim()}\u2069` });
    fragment.append(end);
  }
  listEl.append(fragment);
  syncActiveOption();
  scrollSelectedIntoView();
}

/** A day panel: a 1px line with its name at the start, and its options in a
 *  group named by it. */
export function dayPanel(key) {
  const group = document.createElement('div');
  group.className = 'day-group';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', `raff-panel-${key}`);
  const head = document.createElement('div');
  head.className = 'day-head';
  head.id = `raff-panel-${key}`;
  // The group is named by it; read on its own it would be read twice.
  head.setAttribute('aria-hidden', 'true');
  head.textContent = t(`panel.day.${key}`);
  group.append(head);
  return group;
}

/** Footer copy and the clear button follow the current view state. */
export function syncChrome() {
  searchClearEl.hidden = S.query.length === 0;
  syncShortcutBar();
}

/** The row control holding focus, as what to find again after a rebuild:
 * its row and its classes. `null` when focus is anywhere else. */
export function heldListFocus() {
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
export const OPPOSITE_MOVE = { 'move-up': 'move-down', 'move-down': 'move-up' };

/** Puts focus back on the same control of the same row — or on search, when
 * that row is gone or the control can no longer be pressed. Left alone when
 * something else has focus by now. */
export function restoreListFocus(held) {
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

// A press on the list holds re-renders back until its click has landed.
// WebKit sends `click` only to the element a press began on, and pressing
// the panel is what gives its page the focus: the window's `focus` handler
// refreshed, and a list rebuilt between press and release lost the click —
// nothing was pasted, and the hand settling on the new row opened the hover
// preview instead (2026-10-27). What arrives during the press is drawn
// right after it.
export let pressingList = false;

export let renderHeld = false;

export function installListPress() {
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
  // The keys that pick several items (3.1), ahead of the panel's own.
  window.addEventListener('keydown', pickKey, true);
  window.addEventListener('contextmenu', endListPress, true);
  window.addEventListener('blur', endListPress);
  window.addEventListener(
    'mousemove',
    (e) => {
      if (e.buttons === 0) endListPress();
    },
    true
  );
}

export function endListPress() {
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
export function render() {
  if (pressingList) {
    renderHeld = true;
    return;
  }
  // Every render rebuilds the rows, so a row control holding focus is
  // replaced and focus would fall to <body> (audit 020 ج1).
  const held = heldListFocus();
  try {
    hooks.renderCaptureStrip();
    renderList();
    hooks.actionMenu.sync((id) => S.visible.some((entry) => entry.id === id));
    // The preview shows what is listed: refilled, or closed if it is gone.
    if (S.previewWant) requestPreview(S.previewWant);
    restoreListFocus(held);
  } catch (err) {
    diag('render:threw', err);
    if (S.phase === 'error') return; // already showing the failure state
    S.phase = 'error';
    try {
      setListStructure(false);
      listEl.replaceChildren(failureView());
      syncActiveOption();
    } catch {
      // Last resort: the failure view itself could not be built.
      listEl.textContent = t('panel.failure.title');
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

export let thumbObserver = null;

export const pendingThumbs = new Map();

export function requestThumb(id, img, thumb) {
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

export function resetThumbRequests() {
  if (thumbObserver) thumbObserver.disconnect();
  pendingThumbs.clear();
}

export async function loadThumb(id, img, thumb) {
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
export function markThumbUnavailable(thumb, reason) {
  thumb.dataset.state = 'unavailable';
  const row = thumb.closest('.row');
  row?.classList.add(UNAVAILABLE_CLASS[reason]);
  const note = row?.querySelector('.preview-missing');
  if (note) note.textContent = unavailableWords(reason);
  if (row?.dataset.id) missingThumbs.set(row.dataset.id, reason);
}

export function scrollSelectedIntoView() {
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

export function moveSelection(delta) {
  if (S.visible.length === 0) return;
  const index = S.visible.findIndex((i) => i.id === S.selectedId);
  const next =
    index < 0
      ? delta < 0
        ? S.visible.length - 1
        : 0
      : Math.min(S.visible.length - 1, Math.max(0, index + delta));
  setSelection(S.visible[next].id);
}

/**
 * Moves the selection by touching the two rows that change.
 *
 * `renderList` is deliberately not involved: rebuilding every row to move a
 * highlight one line is what made arrow keys lag on a full shelf. The three
 * things that must stay in step with the selection — the announced row, the
 * shortcut bar and the scroll position — are synced explicitly instead.
 */
export function setSelection(id) {
  if (S.selectedId === id) return;
  S.selectedId = id;
  // The revealed item is left: hidden again (5.1), before the rows are touched.
  if (revealedId() !== null && revealedId() !== id) conceal();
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
  if (S.previewWant && id) requestPreview({ id, mode: 'held' });
}

// ─── Several items, picked to paste together (3.1, feature 01) ───────────
// ⌘-click picks or unpicks a row, ⇧-click and ⇧↑ ⇧↓ pick a run of them. A
// picked row carries its number: the order they paste in, which is the
// order they were copied — oldest first — whatever order the list shows.
// ↵ (or ⇧↵, «الصق معًا») then opens the review (compose.js). With nothing
// picked, every key and click is what it always was.

/** `ids` picked; `anchor` where a run starts; `base` what was picked before
 *  the run began, which the run adds to. */
export const picks = { ids: new Set(), anchor: null, base: null };

export function isPicked(id) {
  return picks.ids.has(id);
}

/** The picked items still on the shelf, in paste order: as copied. */
export function pickedItems() {
  if (picks.ids.size === 0) return [];
  return [...S.state.pinned, ...S.state.history]
    .filter((item) => picks.ids.has(item.id))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** A picked item gone from the shelf (deleted, trimmed) is unpicked. */
export function prunePicks(all) {
  if (picks.ids.size === 0) return;
  const ids = new Set(all.map((item) => item.id));
  for (const id of [...picks.ids]) if (!ids.has(id)) picks.ids.delete(id);
  if (picks.anchor && !ids.has(picks.anchor)) picks.anchor = null;
}

/** A row's pick mark: its number for the eye, and for a screen reader. */
export function markPick(row, id, order = null) {
  row.querySelector(':scope > .pick-badge')?.remove();
  row.querySelector(':scope > .pick-said')?.remove();
  const picked = picks.ids.has(id);
  row.classList.toggle('is-picked', picked);
  if (!picked) return;
  const n = (order ?? pickedItems().map((item) => item.id)).indexOf(id) + 1;
  const badge = document.createElement('span');
  badge.className = 'pick-badge';
  badge.setAttribute('aria-hidden', 'true');
  badge.textContent = String(n);
  const said = document.createElement('span');
  said.className = 'sr-only pick-said';
  said.textContent = t('compose.pick.row', { n: String(n) });
  row.prepend(badge);
  row.append(said);
}

/** Every drawn row's mark, after the picks changed. */
export function syncPickMarks() {
  const order = pickedItems().map((item) => item.id);
  for (const row of listEl.querySelectorAll('.row[data-id]')) markPick(row, row.dataset.id, order);
}

function sayPicks() {
  const n = picks.ids.size;
  announce(n === 0 ? t('compose.pick.none') : plural('compose.pick.count', n));
}

export function togglePick(id) {
  if (picks.ids.has(id)) picks.ids.delete(id);
  else picks.ids.add(id);
  picks.anchor = id;
  picks.base = null;
  syncPickMarks();
  sayPicks();
}

/** Picks the run from the anchor to `id`, added to what was picked before. */
export function pickRunTo(id) {
  const anchor = picks.anchor && S.visible.some((item) => item.id === picks.anchor) ? picks.anchor : (S.selectedId ?? id);
  if (picks.anchor !== anchor || picks.base === null) {
    picks.anchor = anchor;
    const before = new Set(picks.ids);
    before.delete(anchor);
    picks.base = before;
  }
  const from = S.visible.findIndex((item) => item.id === anchor);
  const to = S.visible.findIndex((item) => item.id === id);
  if (from < 0 || to < 0) return;
  const run = S.visible.slice(Math.min(from, to), Math.max(from, to) + 1).map((item) => item.id);
  picks.ids = new Set([...picks.base, ...run]);
  syncPickMarks();
  sayPicks();
}

/** ⇧↑ ⇧↓: the selection moves, and the run follows it. */
export function extendPicks(delta) {
  if (S.visible.length === 0) return;
  if (!S.selectedId) setSelection(S.visible[0].id);
  if (!picks.anchor || picks.base === null) {
    picks.anchor = S.selectedId;
    picks.base = null;
  }
  moveSelection(delta);
  pickRunTo(S.selectedId);
}

/** Unpicks everything. Resolves to whether anything was picked. */
export function clearPicks({ say = false } = {}) {
  const had = picks.ids.size > 0;
  picks.ids.clear();
  picks.anchor = null;
  picks.base = null;
  if (had) {
    syncPickMarks();
    if (say) sayPicks();
  }
  return had;
}

/** A row clicked: ⌘ picks it, ⇧ picks the run to it; a plain click chooses
 *  it, as it always did — and leaves whatever was picked. */
export function clickRow(e, id) {
  if (e.metaKey && !e.ctrlKey) {
    togglePick(id);
    setSelection(id);
    searchEl.focus({ preventScroll: true });
    return;
  }
  if (e.shiftKey && !e.ctrlKey) {
    pickRunTo(id);
    setSelection(id);
    searchEl.focus({ preventScroll: true });
    return;
  }
  clearPicks();
  hooks.chooseClicked(id, e.altKey);
}

function pickKey(e) {
  if (e.isComposing || isReviewOpen() || hooks.actionMenu?.isOpen?.()) return;
  // The preview's own text keeps its keys (selecting in it, 3.1).
  if (e.target?.closest?.('#preview')) return;
  const shiftOnly = e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey;
  if (shiftOnly && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !isIndependentControl(e.target)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const step = isGrid() ? GRID_COLUMNS : 1;
    extendPicks(e.key === 'ArrowDown' ? step : -step);
    return;
  }
  // Esc lets go of the picks first — after the preview, which it closes
  // before anything else.
  if (e.key === 'Escape' && picks.ids.size > 0 && !S.previewWant) {
    e.preventDefault();
    e.stopImmediatePropagation();
    clearPicks({ say: true });
  }
}

export function setFilter(next) {
  const segments = [...filtersEl.querySelectorAll('.segment')];
  if (!segments.some((segment) => segment.dataset.filter === next)) return;
  const changed = S.filter !== next;
  S.filter = next;
  for (const seg of segments) {
    const on = seg.dataset.filter === next;
    seg.classList.toggle('is-active', on);
    seg.setAttribute('aria-selected', String(on));
    seg.tabIndex = on ? 0 : -1;
  }
  if (changed) render();
  // Entering the section asks anew: what was used fades with time.
  if (changed && next === USED) void reloadUsage();
}

export function installFilters() {
  installUsage();
  installPresentation();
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
    // The tablist follows the interface: in Arabic ArrowLeft advances
    // through the visually leftward sequence and ArrowRight returns toward
    // the right edge; in English the other way round (2.1).
    const forward = nextArrow();
    const back = forward === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    if (e.key === forward) nextIndex = (index + 1) % segments.length;
    else if (e.key === back) nextIndex = (index - 1 + segments.length) % segments.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = segments.length - 1;

    if (nextIndex === null) return;
    e.preventDefault();
    e.stopPropagation();
    const next = segments[nextIndex];
    setFilter(next.dataset.filter);
    next.focus();
  });
}

export const GRID_COLUMNS = 3;

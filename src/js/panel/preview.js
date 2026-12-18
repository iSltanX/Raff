// The preview beside the panel (Figma «05 · التفاصيل» 45:5325; decisions
// ت٣٢; 2.1 moved it here): what it shows, its buttons, the name field, and
// hover.

import { diag } from '../diag.js';
import { createHoverIntent } from '../hover-intent.js';
import { onLanguageChange, plural, t } from '../i18n.js';
import { COPY, PIN, TRASH, createIcon } from '../icons.js';
import { TRANSFORMS, timeAgo, transformChanges } from '../logic.js';
import { toggleReveal } from '../presentation/index.js';
import { conceal, masked, maskedWords, revealedId, sensitive } from '../presentation/state.js';
import { api } from '../store.js';
import { labelForm, labelInput, panelEl, previewBareLabelRow, previewBodyEl, previewEl, previewKindEl, previewLabelBtn, previewLabelText, previewNotesEl, previewPinLabelEl, previewSizeEl, previewTransformEl, previewWhenEl, searchEl } from './dom.js';
import { announce, deliverFeedback, enqueueMutation, errorMessage, showToast } from './feedback.js';
import { isWritable } from './keys.js';
import { addToComposition, copyText, installCompose, isReviewOpen, pasteText } from './compose.js';
import { PREVIEW_TOO_LARGE, clearPicks, pickedItems, setSelection, thumbs, unavailableWords } from './list.js';
import { previewPhrase } from './search.js';
import { PIN_TOAST_MS, S, hooks } from './state.js';

/** What the preview calls an item's kind, in the interface language. */
export const KIND_WORDS = new Set(['text', 'link', 'code', 'image']);

export const kindWords = (type) => t(`panel.kind.${KIND_WORDS.has(type) ? type : 'unknown'}`);

/** The row of the two goes when neither is offered. */
export function syncBareLabelRow() {
  previewBareLabelRow.hidden = previewTransformEl.hidden && previewLabelBtn.hidden;
}

export const PREVIEW_TEXT_LIMIT = 1000; // what Rust sends of a long text (PREVIEW_MAX_CHARS)

export function installPreview() {
  for (const slot of previewEl.querySelectorAll('.preview-icon')) {
    slot.replaceWith(createIcon({ copy: COPY, pin: PIN, trash: TRASH }[slot.dataset.icon]));
  }
  installCompose({
    pickedItems,
    clearPicks: () => clearPicks({ say: true }),
    previewSelection,
    currentItem: () => {
      const id = S.previewWant?.id ?? S.selectedId;
      return S.visible.find((entry) => entry.id === id) ?? null;
    },
  });
  installPreviewText();
}

/** What the preview should show — `{ id, mode }`, `mode` 'hover' (it closes
 *  when the pointer leaves) or 'held' (keys or a right-click: it stays). */
/** The side the window is widened to while the preview is on screen. */
export let previewSide = null;

export let previewSync = Promise.resolve();

/** Asks for `want` (or none); applied in order, latest request wins. */
export function requestPreview(want) {
  S.previewWant = want;
  previewSync = previewSync.then(applyPreview).catch((err) => diag('preview:failed', err));
  return previewSync;
}

export async function applyPreview() {
  const want = S.previewWant;
  const item = want && S.visible.find((candidate) => candidate.id === want.id);
  if (!item) {
    if (want) S.previewWant = null;
    return closePreviewWindow();
  }
  if (!previewSide) {
    const side = await api.panelPreviewSide();
    if (S.previewWant !== want) return; // superseded while measuring
    if (side !== 'left' && side !== 'right') {
      S.previewWant = null; // no room beside the panel on this screen
      // Asked for by a key or a right-click: say why nothing happened.
      if (want.mode === 'held') showToast(t('panel.preview.noRoom'));
      return;
    }
    // The panel is pinned to its edge before the window widens away from it.
    document.documentElement.dataset.preview = side;
    previewSide = side;
    fillPreview(item);
    previewEl.hidden = false;
    // Keys keep the focus in the search, so a screen reader hears it opened.
    if (want.mode === 'held') announcePreview(t('panel.preview.opened', { kind: previewKindEl.textContent }));
    await api.setPanelPreview(side);
    return;
  }
  fillPreview(item);
}

export function announcePreview(message) {
  announce(message);
}

/** A preview that goes takes its name field with it, and the keyboard the
 *  field had goes back to search — never left in a field nobody can see. */
export function dropLabelField() {
  closeLabelField({ refocus: document.activeElement === labelInput });
}

export async function closePreviewWindow() {
  if (!previewSide) return;
  dropLabelField();
  forgetPreviewText();
  forgetPreviewContent();
  previewSide = null;
  previewEl.hidden = true;
  delete previewEl.dataset.id;
  await api.setPanelPreview(null);
  if (!previewSide) delete document.documentElement.dataset.preview;
}

/** Closed by Esc, Space or ⌘Y: hover may not reopen it until the pointer moves. */
export function closePreviewByHand() {
  hoverIntent.cancel();
  disarmHover();
  requestPreview(null);
}

/** ⌥L (Sultan, 2026-10-22): the selected pinned item's name field, in its
 *  preview held open. A history row is told why not. */
export async function labelFromKeys(id) {
  const item = S.visible.find((entry) => entry.id === id);
  if (!item) return;
  if (!item.isPinned) {
    showToast(errorMessage('raff/label-not-pinned'), PIN_TOAST_MS, 'error');
    return;
  }
  if (masked(id)) {
    showToast(t('presentation.revealFirst'), PIN_TOAST_MS, 'error');
    return;
  }
  if (S.previewWant?.id !== id || previewEl.hidden) await requestPreview({ id, mode: 'held' });
  if (previewEl.dataset.id !== id || previewEl.hidden) return;
  // Already open (the keyboard went back to search): back to it, as typed.
  if (!labelForm.hidden) labelInput.focus({ preventScroll: true });
  else openLabelField(id);
}

/** The panel was hidden, and Rust narrowed its window with it. */
export function resetPreview() {
  dropLabelField();
  forgetPreviewText();
  forgetPreviewContent();
  // The panel closed or opened anew: nothing stays revealed (5.1).
  conceal();
  // Picks are for the panel in front of the user; it went (3.1).
  clearPicks();
  hoverIntent.cancel();
  disarmHover();
  S.chosenUnderPointer = null;
  S.previewWant = null;
  previewSide = null;
  previewEl.hidden = true;
  delete previewEl.dataset.id;
  delete document.documentElement.dataset.preview;
}

export function togglePreviewFromKeys() {
  if (S.previewWant) {
    closePreviewByHand();
    return;
  }
  if (!S.selectedId && S.visible[0]) setSelection(S.visible[0].id);
  if (S.selectedId) requestPreview({ id: S.selectedId, mode: 'held' });
}

export let previewBodyText = null;

/** A closed preview keeps nothing of the item it showed. */
function forgetPreviewContent() {
  previewBodyEl.replaceChildren();
  previewNotesEl.replaceChildren();
  previewWhenEl.textContent = ''; // it names the source app
  previewBodyText = null;
}

export function fillPreview(item) {
  const sameItem = previewEl.dataset.id === item.id;
  previewEl.dataset.id = item.id;
  previewEl.dataset.type = item.type;
  // Only where a transform would change the item.
  previewTransformEl.hidden = changingTransforms(item.id).length === 0;
  // A name is the shelf's (IMP-07). Another item closes an open field, and
  // the keyboard it had goes back to search.
  // So does the same item no longer pinned (unpinned with the field open).
  if (!sameItem || !item.isPinned) dropLabelField();
  // A hidden item's name is not shown, nor put in a field (5.1).
  const hide = masked(item.id);
  if (hide) {
    dropLabelField();
    labelInput.value = '';
  }
  previewLabelBtn.hidden = !item.isPinned || !labelForm.hidden || hide;
  previewLabelText.textContent = t(item.label ? 'panel.preview.rename' : 'panel.preview.name');
  syncBareLabelRow();
  previewKindEl.textContent = kindWords(item.type);
  previewWhenEl.textContent = [
    timeAgo(item.createdAt),
    item.sourceApp && !hide ? t('panel.preview.from', { app: `\u2068${item.sourceApp}\u2069` }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const chars = [...item.text].length;
  previewSizeEl.hidden = item.type === 'image';
  previewSizeEl.textContent =
    chars > PREVIEW_TEXT_LIMIT
      ? t('panel.preview.moreThan', { limit: PREVIEW_TEXT_LIMIT })
      : plural('core.count.chars', chars);

  // Re-rendering the list refills the preview; rebuild only what changed.
  const body = hide ? '\u0000hidden' : item.text;
  if (!sameItem || previewBodyText !== body) {
    previewBodyText = body;
    previewBodyEl.replaceChildren(hide ? maskedContent(item) : previewContent(item));
    expandToken++;
    expandedKey = null;
    shownText = null;
    syncFindBar();
    syncSelectionWords();
  }
  previewBodyEl.scrollTop = sameItem ? previewBodyEl.scrollTop : 0;
  // A picture is no text to collect.
  if (composeAddEl) composeAddEl.parentElement.hidden = item.type === 'image';
  // The whole text, and where the search matched in it (3.1).
  if (!hide) void expandPreview(item);

  const notes = [];
  const counts = [
    item.copyCount > 0 ? t('panel.preview.copied', { times: plural('core.count.times', item.copyCount) }) : null,
    item.pasteCount > 0 ? t('panel.preview.pasted', { times: plural('core.count.times', item.pasteCount) }) : null,
  ].filter(Boolean);
  // Said on their own: the «التعلّم» tab they pointed to is gone (ت١٠٨).
  if (counts.length > 0) notes.push(counts.join(' · '));
  const retentionDays = S.state.settings?.retentionDays ?? 0;
  if (item.isPinned) {
    notes.push(t('panel.preview.pinnedKept'));
  } else if (retentionDays > 0) {
    const left = Math.ceil((item.createdAt + retentionDays * 86_400_000 - Date.now()) / 86_400_000);
    notes.push(left < 1 ? t('panel.preview.goesToday') : t('panel.preview.goesIn', { days: plural('core.count.days', left) }));
  }
  previewNotesEl.replaceChildren(
    ...notes.map((line) => {
      const p = document.createElement('p');
      p.textContent = line;
      return p;
    })
  );
  previewPinLabelEl.textContent = t(item.isPinned ? 'panel.preview.unpin' : 'panel.preview.pin');
}

/** Originals already fetched for the preview, the latest few. */
export const fullImages = new Map();

export const FULL_IMAGE_CACHE = 4;

export const FULL_IMAGE_SETTLE_MS = 150;

export function rememberFullImage(id, url) {
  fullImages.delete(id);
  fullImages.set(id, url);
  while (fullImages.size > FULL_IMAGE_CACHE) fullImages.delete(fullImages.keys().next().value);
}

/** What a hidden item's preview shows (5.1): its kind, and the way to it. */
function maskedContent(item) {
  const frame = document.createElement('div');
  frame.className = 'presentation-placeholder';
  const words = document.createElement('p');
  words.className = 'is-masked';
  words.textContent = maskedWords(item.type);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn';
  button.dataset.action = 'reveal';
  button.tabIndex = -1;
  button.setAttribute('aria-keyshortcuts', 'Alt+R');
  const label = document.createElement('span');
  label.textContent = t('presentation.reveal');
  const keys = document.createElement('bdi');
  keys.className = 'btn-keys';
  keys.textContent = '⌥R';
  button.append(label, keys);
  frame.append(words, button);
  return frame;
}

export function previewContent(item) {
  if (item.type === 'image') {
    const frame = document.createElement('div');
    frame.className = 'preview-picture';
    sensitive(frame, item.id);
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
      missing.textContent = unavailableWords(reason);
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
  sensitive(text, item.id);
  text.textContent = item.text; // clip content → textContent
  // Selectable, by the mouse or — once Tab brings the keyboard here — by
  // ⇧ and the arrows (3.1, feature 14).
  text.tabIndex = 0;
  text.setAttribute('aria-label', t('compose.preview.textLabel'));
  return text;
}

export function installPreviewPress() {
  // Pressing a preview button never takes the focus from the search — the
  // name field excepted, which is typed in.
  previewEl.addEventListener('mousedown', (e) => {
    // The text is for selecting (3.1): a press there starts a selection, and
    // holds a hover preview open while it is made.
    if (e.target?.closest?.('.preview-text')) {
      if (S.previewWant) S.previewWant.mode = 'held';
      return;
    }
    if (!isWritable(e.target)) e.preventDefault();
  });
}

// ─── The actions menu (2.1; it was «لصق محوَّلًا», phase 10) ───────────────
// ⌃⏎ (it was «لصق بلا تشكيل») opens the seven transforms by the selected row.
// The numbers are fixed, by the key's place so they work on the Arabic layout
// too; one that would not change the item stays in its place, dimmed, and
// the first that would is where ↵ starts — ⌃⏎ ↵ on text with tashkeel is
// what ⌃⏎ was. With nothing to change, or a picture, ⌃⏎ is ⏎. Rust turns
// the full text; this only asks logic.js which transforms change the item.
// ⌘K, or «الإجراءات…» in the preview, opens the same menu on every action
// that applies to the item (`src/js/actions/`).

/** The transforms that would change this item: what the menu offers. A
 *  long text reaches the panel cut (`PREVIEW_MAX_CHARS`) while Rust turns all
 *  of it, so on a cut one every transform is offered — none is called
 *  unchanged on the strength of a part (review 2026-12-02). A link is never
 *  offered «بتصحيح التخطيط»: it is copied, not typed on the wrong layout, so
 *  ⌃⏎ on a link nothing else changes stays ⏎ (Sultan, 2026-12-02). */
export function changingTransforms(id) {
  const item = S.visible.find((entry) => entry.id === id);
  if (!item || item.type === 'image') return [];
  const cut = [...item.text].length > PREVIEW_TEXT_LIMIT;
  return TRANSFORMS.filter((t) => !(t.id === 'layout' && item.type === 'link'))
    .filter((t) => cut || transformChanges(t.id, item.text))
    .map((t) => t.id);
}

export function openLabelField(id) {
  const item = [...S.state.pinned, ...S.state.history].find((entry) => entry.id === id);
  if (!item?.isPinned || masked(id)) return;
  // A name being typed holds the preview: the pointer wandering off a hover
  // preview no longer closes it, nor does resting on another row.
  if (S.previewWant) S.previewWant.mode = 'held';
  labelInput.value = item.label ?? '';
  labelForm.hidden = false;
  previewLabelBtn.hidden = true; // the field takes the button's place
  syncBareLabelRow();
  labelInput.focus({ preventScroll: true });
  labelInput.select();
}

export function closeLabelField({ refocus = true } = {}) {
  if (labelForm.hidden) return;
  labelForm.hidden = true;
  const shown = S.visible.find((entry) => entry.id === previewEl.dataset.id);
  previewLabelBtn.hidden = !shown?.isPinned || masked(shown.id);
  syncBareLabelRow();
  if (refocus) searchEl.focus({ preventScroll: true });
}

export function installPreviewActions() {
  labelForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = previewEl.dataset.id;
    const label = labelInput.value.trim();
    closeLabelField();
    if (!id) return;
    const item = S.state.pinned.find((entry) => entry.id === id);
    if (item && (item.label ?? '') === label) return; // nothing changed, nothing written
    enqueueMutation(async () => {
      try {
        await api.setLabel(id, label || null);
        await hooks.refresh();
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
    // With text selected in the preview, paste and copy act on it (3.1).
    const selected = previewSelection();
    switch (button.dataset.action) {
      case 'paste':
        if (selected) void pasteText(selected.text);
        else hooks.paste(id, false);
        return;
      case 'plain':
        if (selected) void pasteText(selected.text, { plain: true });
        else hooks.paste(id, true);
        return;
      case 'compose-add':
        void addToComposition();
        return;
      case 'reveal':
        setSelection(id);
        toggleReveal(id);
        return;
      case 'transform':
        if (hooks.actionMenu.mode() === 'transform') hooks.actionMenu.close();
        else hooks.openActionMenu(id, 'transform');
        return;
      case 'actions':
        if (hooks.actionMenu.mode() === 'all') hooks.actionMenu.close();
        else hooks.openActionMenu(id, 'all');
        return;
      case 'label':
        openLabelField(id);
        return;
      case 'copy':
        if (selected) void copyText(selected.text, 'compose.selection.copied');
        else hooks.copyItem(id);
        return;
      case 'pin':
        hooks.togglePinItem(id);
        return;
      case 'delete':
        hooks.deleteItem(id);
        return;
    }
  });
}

// Hover previews only: it never selects, focuses, copies or pastes.
export const hoverIntent = createHoverIntent({
  isOpen: () => Boolean(S.previewWant),
  onRest(id) {
    if (S.previewWant?.mode === 'held') return; // keys or a right-click own it now
    requestPreview({ id, mode: 'hover' });
  },
  onAway() {
    if (S.previewWant?.mode === 'hover') requestPreview(null);
  },
});

// A panel that appears under a resting pointer has not been pointed at: WebKit
// re-sends the pointer where it already is when content changes under it.
// Hover counts again once the pointer has actually moved.
export let hoverArmed = true;

export let armedFrom = null;

/** The row a click chose, while the pointer has not left it (`chooseClicked`). */

export function disarmHover() {
  hoverArmed = false;
  armedFrom = null;
}

// Rows that move under a parked pointer (a keystroke re-rendering the list,
// an arrow scrolling it) are reported at the point the pointer already had;
// only a new point is someone pointing.
export let lastPointer = null;

export function onPointer(e) {
  const target = e.target;
  if (!target?.closest) return;
  // A row being dragged over the others is no one resting on them.
  if (S.rowDrag?.ghost) return;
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
  if (row && row.dataset.id === S.chosenUnderPointer) return;
  S.chosenUnderPointer = null;
  if (row) hoverIntent.over(row.dataset.id, e.clientX, e.clientY);
  else if (panelEl.contains(target)) hoverIntent.between();
}

export function installHover() {
  document.addEventListener('mouseover', onPointer);
  document.addEventListener('mousemove', onPointer);
  document.addEventListener('mouseout', (e) => {
    const to = e.relatedTarget;
    if (to && (panelEl.contains(to) || previewEl.contains(to))) return;
    hoverIntent.away();
  });
}

// ─── The whole text, where it matched, and a part of it (3.1) ─────────────
// Features 13 and 14. The rows carry 1000 characters; the preview shows the
// whole text (`get_item_text`), opens on the place the search matched
// (`find_in_item`, snippet.rs), «1 من 3» with ↑ ↓ (⌘G ⇧⌘G) between the
// places, and says where the match came from when it is a pinned name or a
// picture's text. Text selected in it pastes and copies instead of the whole
// item — ↵ ⌥↵ ⌘C, and the buttons say so — until the selection goes.

/** Whole texts fetched for the preview, the latest few. */
export const fullTexts = new Map();

export const FULL_TEXT_CACHE = 4;

function rememberFullText(id, text) {
  fullTexts.delete(id);
  fullTexts.set(id, text);
  while (fullTexts.size > FULL_TEXT_CACHE) fullTexts.delete(fullTexts.keys().next().value);
}

/** What the preview's text shows: `{ id, text, found, at }` — `found` is
 *  `find_in_item`'s answer for the phrase, `at` the place shown. */
export let shownText = null;

let expandToken = 0;
let expandedKey = null;
let findEl = null;
let composeAddEl = null;

function previewTextEl() {
  return previewBodyEl.querySelector('.preview-text');
}

/** Fetches what the preview needs past the row — the whole text, the
 *  places — once per item and phrase; the latest request wins. */
export async function expandPreview(item) {
  if (masked(item.id)) return;
  const phrase = previewPhrase();
  const key = `${item.id}\u0000${phrase}`;
  if (key === expandedKey) return;
  const token = ++expandToken;
  let text = item.type === 'image' ? null : item.text;
  const cut = text !== null && [...text].length > PREVIEW_TEXT_LIMIT;
  if (cut) {
    text = fullTexts.get(item.id) ?? null;
    if (text === null) {
      try {
        text = await api.getItemText(item.id);
        rememberFullText(item.id, text);
      } catch (err) {
        diag('preview:text-failed', err);
        text = item.text; // what the row has, rather than nothing
      }
    }
  }
  let found = null;
  if (phrase) {
    try {
      found = await api.findInItem(item.id, phrase);
    } catch (err) {
      diag('preview:find-failed', err);
    }
  }
  if (token !== expandToken || previewEl.dataset.id !== item.id || masked(item.id)) return;
  expandedKey = key;
  showPreviewText(item, text, found, { cut });
}

function showPreviewText(item, text, found, { cut }) {
  const hits = found?.source ? found.hits : [];
  shownText = { id: item.id, text, found: hits.length > 0 ? found : null, at: 0 };
  const textEl = previewTextEl();
  if (textEl && text !== null) {
    const marked = found?.source === 'text' ? hits : [];
    const plain = marked.length === 0 && !textEl.querySelector('mark');
    if (!plain || textEl.textContent !== text) fillMarked(textEl, text, marked, 0);
  }
  if (cut && text !== item.text) {
    previewSizeEl.textContent = plural('core.count.chars', [...text].length);
  }
  syncFindBar();
  syncSelectionWords();
  revealCurrent();
}

/** `text` into `el`, the places marked; `current` stands out. */
function fillMarked(el, text, hits, current) {
  const parts = [];
  let at = 0;
  hits.forEach((hit, index) => {
    if (hit.start < at || hit.end > text.length) return;
    if (hit.start > at) parts.push(document.createTextNode(text.slice(at, hit.start)));
    const mark = document.createElement('mark');
    mark.className = 'preview-hit';
    mark.dataset.hit = String(index);
    if (index === current) mark.classList.add('is-current');
    mark.textContent = text.slice(hit.start, hit.end);
    parts.push(mark);
    at = hit.end;
  });
  if (at < text.length) parts.push(document.createTextNode(text.slice(at)));
  el.replaceChildren(...parts);
}

/** The current place in view, a third of the way down. */
function revealCurrent() {
  const mark = previewTextEl()?.querySelector('mark.is-current');
  if (!mark) return;
  const top = mark.getBoundingClientRect().top - previewBodyEl.getBoundingClientRect().top + previewBodyEl.scrollTop;
  previewBodyEl.scrollTop = Math.max(0, top - previewBodyEl.clientHeight / 3);
}

function hitsShown() {
  return shownText?.found?.hits ?? [];
}

/** ↑ ↓ (⌘G ⇧⌘G): the previous or next place, round from the last. */
export function stepMatch(delta) {
  const hits = hitsShown();
  if (hits.length === 0) return;
  shownText.at = (shownText.at + delta + hits.length) % hits.length;
  for (const mark of previewTextEl()?.querySelectorAll('mark.preview-hit') ?? []) {
    mark.classList.toggle('is-current', Number(mark.dataset.hit) === shownText.at);
  }
  syncFindBar();
  revealCurrent();
  announce(positionWords());
}

function positionWords() {
  return t('compose.find.position', { n: String(shownText.at + 1), total: String(shownText.found.total) });
}

/** The sentence or the paragraph around the place shown. */
export function partAround(kind) {
  const hit = hitsShown()[shownText?.at ?? 0];
  if (!hit) return null;
  const source = shownText.found.source === 'text' ? shownText.text : shownText.found.context;
  const [from, to] = hit[kind];
  return source?.slice(from, to) || null;
}

function buildFindBar() {
  findEl = document.createElement('div');
  findEl.className = 'preview-find';
  findEl.id = 'preview-find';
  findEl.hidden = true;
  findEl.setAttribute('role', 'group');
  findEl.setAttribute('data-i18n-attrs', 'aria-label=compose.find.label');
  findEl.setAttribute('aria-label', t('compose.find.label'));
  const node = (tag, className, attrs = {}, words = null) => {
    const made = document.createElement(tag);
    if (className) made.className = className;
    for (const [name, value] of Object.entries(attrs)) made.setAttribute(name, value);
    if (words) {
      const span = document.createElement('span');
      span.dataset.i18n = words;
      span.textContent = t(words);
      made.append(span);
    }
    return made;
  };
  const step = (find, keys, label, arrow) => {
    const button = node('button', 'preview-find-step', {
      type: 'button',
      'data-find': find,
      tabindex: '-1',
      'aria-keyshortcuts': keys,
      'data-i18n-attrs': `aria-label=${label};title=${label}`,
      'aria-label': t(label),
      title: t(label),
    });
    button.textContent = arrow;
    return button;
  };
  const position = node('span', 'preview-find-position', { id: 'preview-find-position' });
  const source = node('p', 'preview-find-source', { id: 'preview-find-source' });
  source.hidden = true;
  findEl.append(
    position,
    step('previous', 'Shift+Meta+G', 'compose.find.previous', '↑'),
    step('next', 'Meta+G', 'compose.find.next', '↓'),
    node('span', 'preview-find-spacer'),
    node('button', 'btn preview-find-action', { type: 'button', 'data-find': 'sentence', tabindex: '-1' }, 'compose.find.copySentence'),
    node('button', 'btn preview-find-action', { type: 'button', 'data-find': 'paragraph', tabindex: '-1' }, 'compose.find.pasteParagraph'),
    source
  );
  findEl.addEventListener('click', (e) => {
    const button = e.target.closest?.('[data-find]');
    if (!button) return;
    switch (button.dataset.find) {
      case 'previous':
        stepMatch(-1);
        return;
      case 'next':
        stepMatch(1);
        return;
      case 'sentence':
        void copyText(partAround('sentence'), 'compose.find.sentenceCopied');
        return;
      case 'paragraph':
        void pasteText(partAround('paragraph'));
        return;
    }
  });
  previewBodyEl.parentNode.insertBefore(findEl, previewBodyEl);
}

/** The bar says where the place is, or goes when there is none. */
export function syncFindBar() {
  if (!findEl) return;
  const hits = hitsShown();
  findEl.hidden = hits.length === 0;
  if (hits.length === 0) return;
  findEl.querySelector('#preview-find-position').textContent = positionWords();
  for (const step of findEl.querySelectorAll('.preview-find-step')) step.disabled = hits.length < 2;
  const source = findEl.querySelector('#preview-find-source');
  const { found } = shownText;
  source.hidden = found.source === 'text';
  if (found.source !== 'text') {
    const hit = hits[shownText.at];
    const words = document.createElement('span');
    words.className = 'preview-find-where';
    words.textContent = t(found.source === 'label' ? 'compose.find.inLabel' : 'compose.find.inPicture');
    // The paragraph of the place, marked: the user's text, in its direction.
    const context = document.createElement('span');
    context.className = 'preview-find-context';
    context.dir = 'auto';
    sensitive(context, shownText.id);
    const [from, to] = hit.paragraph;
    fillMarked(context, found.context.slice(from, to), [{ start: hit.start - from, end: hit.end - from }], 0);
    source.replaceChildren(words, context);
  }
}

/** Where a node's offset stands in `root`'s text. */
function offsetIn(root, node, offset) {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** The text node and offset at `offset` in `root`'s text. */
function pointAt(root, offset) {
  const walker = document.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  let left = offset;
  let node = walker.nextNode();
  let last = null;
  while (node) {
    if (left <= node.data.length) return [node, left];
    left -= node.data.length;
    last = node;
    node = walker.nextNode();
  }
  return last ? [last, last.data.length] : [root, 0];
}

/** Selects `[start, end)` of the preview's text (the keyboard, the tests). */
export function selectInPreview(start, end = start) {
  const textEl = previewTextEl();
  const selection = window.getSelection?.();
  if (!textEl || !selection) return false;
  const range = document.createRange();
  range.setStart(...pointAt(textEl, start));
  range.setEnd(...pointAt(textEl, end));
  selection.removeAllRanges();
  selection.addRange(range);
  syncSelectionWords();
  return true;
}

/**
 * The text selected in the preview — `{ item, text, start, end }`, offsets
 * in the whole text — or null. Sliced from the text as copied, so its lines,
 * tashkeel and direction come as they are.
 */
export function previewSelection() {
  if (previewEl.hidden || masked(previewEl.dataset.id)) return null;
  const textEl = previewTextEl();
  const selection = window.getSelection?.();
  if (!textEl || !selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!textEl.contains(range.startContainer) || !textEl.contains(range.endContainer)) return null;
  const start = offsetIn(textEl, range.startContainer, range.startOffset);
  const end = offsetIn(textEl, range.endContainer, range.endOffset);
  if (end <= start) return null;
  const id = previewEl.dataset.id;
  const item = [...S.state.pinned, ...S.state.history].find((entry) => entry.id === id);
  if (!item) return null;
  return { item, text: textEl.textContent.slice(start, end), start, end };
}

const SELECTION_WORDS = [
  ['paste', 'panel.preview.paste', 'compose.preview.pasteSelection'],
  ['plain', 'panel.preview.plain', 'compose.preview.plainSelection'],
  ['copy', 'panel.preview.copy', 'compose.preview.copySelection'],
  ['compose-add', 'compose.preview.add', 'compose.preview.addSelection'],
];

/** The buttons say whether they act on the item or on the selection. */
export function syncSelectionWords() {
  const selected = Boolean(previewSelection());
  previewEl.classList.toggle('has-selection', selected);
  for (const [action, whole, part] of SELECTION_WORDS) {
    const words = previewEl.querySelector(`[data-action="${action}"] [data-i18n]`);
    if (!words) continue;
    const key = selected ? part : whole;
    if (words.dataset.i18n !== key) {
      words.dataset.i18n = key;
      words.textContent = t(key);
    }
  }
}

/** The keyboard into the text: the caret at the place shown, or the start. */
export function focusPreviewText() {
  const textEl = previewTextEl();
  if (!textEl) return false;
  textEl.focus({ preventScroll: true });
  if (!previewSelection()) {
    const hit = hitsShown()[shownText?.at ?? 0];
    selectInPreview(hit && shownText.found.source === 'text' ? hit.start : 0);
  }
  return true;
}

function forgetPreviewText() {
  expandToken++;
  expandedKey = null;
  shownText = null;
  if (findEl) findEl.hidden = true;
  if (previewEl.contains(document.activeElement)) searchEl.focus({ preventScroll: true });
}

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);

/** The caret and the selection in the text, by the keys WebKit's own text
 *  uses — on text that is not editable, where it would not move them. */
function moveInText(e) {
  const selection = window.getSelection?.();
  if (!selection?.modify) return; // left to the browser
  const across = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
  let direction;
  let unit;
  if (across) {
    direction = e.key === 'ArrowLeft' ? 'left' : 'right';
    unit = e.metaKey ? 'lineboundary' : e.altKey ? 'word' : 'character';
  } else if (e.key === 'Home' || e.key === 'End') {
    direction = e.key === 'Home' ? 'backward' : 'forward';
    unit = 'lineboundary';
  } else {
    direction = e.key === 'ArrowUp' ? 'backward' : 'forward';
    unit = e.metaKey ? 'documentboundary' : e.altKey ? 'paragraph' : 'line';
  }
  e.preventDefault();
  selection.modify(e.shiftKey ? 'extend' : 'move', direction, unit);
  syncSelectionWords();
}

function previewTextKey(e) {
  if (e.isComposing || previewEl.hidden || isReviewOpen() || hooks.actionMenu?.isOpen?.()) return;
  const textEl = previewTextEl();
  const inText = Boolean(textEl && e.target?.nodeType === 1 && textEl.contains(e.target));
  const handled = () => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  if (e.metaKey && !e.altKey && !e.ctrlKey && e.code === 'KeyG' && hitsShown().length > 0) {
    handled();
    if (!e.repeat) stepMatch(e.shiftKey ? -1 : 1);
    return;
  }
  const selected = previewSelection();
  if (selected && e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    handled();
    if (!e.repeat) void pasteText(selected.text, { plain: e.altKey });
    return;
  }
  if (selected && e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyC') {
    handled();
    if (!e.repeat) void copyText(selected.text, 'compose.selection.copied');
    return;
  }
  if (e.key === 'Tab' && !e.metaKey && !e.altKey && !e.ctrlKey) {
    if (!e.shiftKey && e.target === searchEl && textEl) {
      handled();
      focusPreviewText();
      return;
    }
    if (e.shiftKey && inText) {
      handled();
      searchEl.focus({ preventScroll: true });
      return;
    }
  }
  if (!inText) return;
  if (e.key === 'Escape') {
    handled();
    if (selected) window.getSelection().collapseToStart();
    else searchEl.focus({ preventScroll: true });
    syncSelectionWords();
    return;
  }
  if (e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyA') {
    handled();
    selectInPreview(0, textEl.textContent.length);
    return;
  }
  if (ARROWS.has(e.key)) {
    // The list does not move under a caret that is in the text.
    e.stopImmediatePropagation();
    moveInText(e);
    return;
  }
  if (e.key === 'PageUp' || e.key === 'PageDown') e.stopImmediatePropagation(); // the text scrolls
}

function installPreviewText() {
  buildFindBar();
  const row = document.createElement('div');
  row.className = 'preview-pair is-flex preview-compose-row';
  composeAddEl = document.createElement('button');
  composeAddEl.type = 'button';
  composeAddEl.className = 'btn';
  composeAddEl.dataset.action = 'compose-add';
  composeAddEl.tabIndex = -1;
  composeAddEl.setAttribute('aria-keyshortcuts', 'Alt+A');
  const words = document.createElement('span');
  words.dataset.i18n = 'compose.preview.add';
  words.textContent = t('compose.preview.add');
  const keys = document.createElement('bdi');
  keys.className = 'btn-keys';
  keys.textContent = '⌥A';
  composeAddEl.append(words, keys);
  row.append(composeAddEl);
  const firstPair = previewEl.querySelector('.preview-actions .preview-pair');
  if (firstPair) firstPair.after(row);
  else previewEl.querySelector('.preview-actions')?.append(row);

  document.addEventListener('selectionchange', () => syncSelectionWords());
  previewEl.addEventListener('mouseup', () => syncSelectionWords());
  window.addEventListener('keydown', previewTextKey, true);
  onLanguageChange(() => {
    syncFindBar();
    syncSelectionWords();
  });
}

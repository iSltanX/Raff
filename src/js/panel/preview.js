// The preview beside the panel (Figma «05 · التفاصيل» 45:5325; decisions
// ت٣٢; 2.1 moved it here): what it shows, its buttons, the name field, and
// hover.

import { diag } from '../diag.js';
import { createHoverIntent } from '../hover-intent.js';
import { plural, t } from '../i18n.js';
import { COPY, PIN, TRASH, createIcon } from '../icons.js';
import { TRANSFORMS, timeAgo, transformChanges } from '../logic.js';
import { api } from '../store.js';
import { labelForm, labelInput, panelEl, previewBareLabelRow, previewBodyEl, previewEl, previewKindEl, previewLabelBtn, previewLabelText, previewNotesEl, previewPinLabelEl, previewSizeEl, previewTransformEl, previewWhenEl, searchEl } from './dom.js';
import { announce, deliverFeedback, enqueueMutation, errorMessage, showToast } from './feedback.js';
import { isWritable } from './keys.js';
import { PREVIEW_TOO_LARGE, setSelection, thumbs, unavailableWords } from './list.js';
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
}

/** What the preview should show — `{ id, mode }`, `mode` 'hover' (it closes
 *  when the pointer leaves) or 'held' (keys or a right-click: it stays). */
//MOVED let previewWant = null;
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
  if (S.previewWant?.id !== id || previewEl.hidden) await requestPreview({ id, mode: 'held' });
  if (previewEl.dataset.id !== id || previewEl.hidden) return;
  // Already open (the keyboard went back to search): back to it, as typed.
  if (!labelForm.hidden) labelInput.focus({ preventScroll: true });
  else openLabelField(id);
}

/** The panel was hidden, and Rust narrowed its window with it. */
export function resetPreview() {
  dropLabelField();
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
  previewLabelBtn.hidden = !item.isPinned || !labelForm.hidden;
  previewLabelText.textContent = t(item.label ? 'panel.preview.rename' : 'panel.preview.name');
  syncBareLabelRow();
  previewKindEl.textContent = kindWords(item.type);
  previewWhenEl.textContent = [
    timeAgo(item.createdAt),
    item.sourceApp ? t('panel.preview.from', { app: `\u2068${item.sourceApp}\u2069` }) : null,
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
  if (!sameItem || previewBodyText !== item.text) {
    previewBodyText = item.text;
    previewBodyEl.replaceChildren(previewContent(item));
  }
  previewBodyEl.scrollTop = sameItem ? previewBodyEl.scrollTop : 0;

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

export function previewContent(item) {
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
  text.textContent = item.text; // clip content → textContent
  return text;
}

export function installPreviewPress() {
  // Pressing a preview button never takes the focus from the search — the
  // name field excepted, which is typed in.
  previewEl.addEventListener('mousedown', (e) => {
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
  if (!item?.isPinned) return;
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
  previewLabelBtn.hidden = !shown?.isPinned;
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
    switch (button.dataset.action) {
      case 'paste':
        hooks.paste(id, false);
        return;
      case 'plain':
        hooks.paste(id, true);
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
        hooks.copyItem(id);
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
//MOVED let chosenUnderPointer = null;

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

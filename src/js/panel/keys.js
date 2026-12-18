// The keyboard (2.1 moved it here): full control, mouse optional — the
// panel's keys, the contextual legend, and the context menu.

import { t } from '../i18n.js';
import { toggleReveal } from '../presentation/index.js';
import { presenting, revealedId } from '../presentation/state.js';
import { api } from '../store.js';
import { footerHintEl, panelEl, searchEl } from './dom.js';
import { GRID_COLUMNS, canReorderByKeys, isGrid, movePinned, moveSelection, render, setSelection } from './list.js';
import { closePreviewByHand, hoverIntent, labelFromKeys, requestPreview, togglePreviewFromKeys } from './preview.js';
import { cancelRowDrag, compactPutHint, handleRackKey, rackKeyFor, renderRackRail } from './racks.js';
import { caretAtEnd } from './search.js';
import { S, hooks } from './state.js';

/** Quick paste: ⌘1–⌘9 choose the first nine visible rows. */
export const QUICK_SLOTS = 9;

export function shortcutHint(keys, label) {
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

/** Contextual keyboard legend. It advertises only actions that can run in the
 * current state, and uses the selected item's real pin state for the label. */
export function syncShortcutBar() {
  const selected = S.visible.find((item) => item.id === S.selectedId) ?? null;
  const independentFocus = isIndependentControl(document.activeElement);
  let actions;

  if (S.query) {
    actions = selected && !independentFocus
      ? [
          ['↑↓', t('panel.keys.navigate')],
          ['↵', t('panel.keys.choose')],
          ['⌘C', t('panel.keys.copy')],
          ['⌥P', t(selected.isPinned ? 'panel.keys.unpin' : 'panel.keys.pin')],
          // Shown last, kept first: the way out of a search (`fitLegend`).
          ['Esc', t('panel.keys.clearSearch'), -1],
        ]
      : [['Esc', t('panel.keys.clearSearch')]];
  } else if (selected) {
    actions = [
      ...(!independentFocus ? [['↵', t('panel.keys.paste')]] : []),
      ...(!independentFocus ? [['⌘C', t('panel.keys.copy')]] : []),
      ['⌥P', t(selected.isPinned ? 'panel.keys.unpin' : 'panel.keys.pin')],
      ['⌘⌫', t('panel.keys.delete')],
      ...(canReorderByKeys() ? [['⌥↑↓', t('panel.keys.reorder')]] : []),
    ];
  } else {
    actions = [
      ...(S.visible.length > 0 ? [['⌘1–9', t('panel.keys.quickPaste')]] : []),
      ['⌘F', t('panel.keys.search')],
      ['⌘,', t('panel.keys.settings')],
    ];
  }

  // While presenting (5.1), the way to the selected item's content comes first.
  if (selected && presenting() && !independentFocus) {
    actions.unshift(['⌥R', t(revealedId() === selected.id ? 'presentation.hide.short' : 'presentation.reveal.short'), -1]);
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
export function fitLegend() {
  const hints = [...footerHintEl.children];
  for (const hint of hints) hint.hidden = false;
  const byNeed = [...hints].sort((a, b) => Number(b.dataset.rank) - Number(a.dataset.rank));
  for (const hint of byNeed) {
    if (footerHintEl.scrollWidth <= footerHintEl.clientWidth) break;
    hint.hidden = true;
  }
}

export function installLegendFit() {
  // Measured with the fallback face, the legend may fit where Almarai and
  // Inter do not: measured again once they are in.
  document.fonts?.ready?.then(() => fitLegend()).catch(() => {});
}

/** Enter (⌥ for plain), ⌘C, ⌥P, ⌥L and ⌘⌫ — the keys that act on one item. */
export function actsOnItem(e) {
  if (e.shiftKey) return false;
  if (e.key === 'Enter' && !e.metaKey) return true;
  if (e.ctrlKey) return false;
  if (e.metaKey && !e.altKey && (e.code === 'KeyC' || e.key === 'Backspace')) return true;
  return e.altKey && !e.metaKey && (e.code === 'KeyP' || e.code === 'KeyL');
}

// ─── Keyboard (full control — mouse optional) ─────────────────────────────

export function setQuickSlotsVisible(on) {
  panelEl.classList.toggle('show-slots', on);
}

export function installKeys() {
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
    if (hooks.actionMenu.isOpen()) {
      hooks.actionMenu.key(e);
      return;
    }
    if (e.key === 'Meta') {
      setQuickSlotsVisible(true);
      return;
    }
    // Esc closes the preview before it closes anything else — and it stays
    // closed: a pointer still resting on the row has to move to ask again.
    if (e.key === 'Escape' && S.previewWant) {
      e.preventDefault();
      closePreviewByHand();
      return;
    }
    // ⌘Y toggles the preview of the selection (Quick Look's key); so does Space
    // while there is nothing typed — with a query, Space is a space. A held key
    // repeats; it is still one press.
    const previewKey =
      (e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyY') ||
      (e.key === ' ' && !e.metaKey && !e.altKey && !e.ctrlKey && !S.query && !isIndependentControl(e.target));
    if (previewKey) {
      e.preventDefault();
      if (!e.repeat) togglePreviewFromKeys();
      return;
    }
    // The keys the preview shows (↵ ⌥↵ ⌘C ⌥P ⌘⌫) act on the item it shows: an
    // item previewed by hover or a right-click becomes the selection first.
    if (S.previewWant && S.previewWant.id !== S.selectedId && actsOnItem(e)) {
      setSelection(S.previewWant.id);
    }
    // ⌘K: the item's actions (2.1) — the item the preview shows, else the
    // selection, else the first row. A held key is one press.
    if (e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyK') {
      e.preventDefault();
      if (e.repeat) return;
      const id = S.previewWant?.id ?? S.selectedId ?? S.visible[0]?.id ?? null;
      if (id && id !== S.selectedId) setSelection(id);
      hooks.openActionMenu(id, 'all');
      return;
    }
    // The keys below that act on an item act once however long they are held
    // (DS-008): the repeats are still prevented, so they reach nothing else.
    if (e.metaKey && !e.ctrlKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
      const item = S.visible[Number(e.code.slice(5)) - 1];
      e.preventDefault();
      if (item && !e.repeat) {
        setSelection(item.id);
        hooks.paste(item.id, e.altKey);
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
      hooks.recover();
      return;
    }
    if (
      e.metaKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      e.code === 'KeyZ' &&
      S.activeDelete
    ) {
      e.preventDefault();
      hooks.undoLastDelete();
      return;
    }
    // With a query too (phase 7): the row's buttons left the tab order, so in
    // search these keys are the keyboard's only way to the item.
    if (
      S.selectedId &&
      e.altKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      e.code === 'KeyP'
    ) {
      e.preventDefault();
      if (!e.repeat) hooks.togglePinItem(S.selectedId); // held down: pinned once, not flipped back
      return;
    }
    // By the key's place (`code`), as ⌥P: the same key in every layout.
    if (
      S.selectedId &&
      e.altKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      e.code === 'KeyL'
    ) {
      e.preventDefault();
      if (!e.repeat) labelFromKeys(S.selectedId); // held down: one press
      return;
    }
    // ⌥R: the selected item's content while presenting (5.1), and back.
    if (
      S.selectedId &&
      presenting() &&
      e.altKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      e.code === 'KeyR'
    ) {
      e.preventDefault();
      if (!e.repeat) toggleReveal(S.selectedId);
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
      if (S.selectedId && !e.repeat) hooks.deleteItem(S.selectedId, { restoreFocus: true });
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
      if (!e.repeat) movePinned(S.selectedId, e.key === 'ArrowUp' ? -1 : 1);
      return;
    }

    // Buttons and the roving filter tabs own their native activation keys. The
    // search input is the one exception: Arrow/Page/Enter intentionally operate
    // the active option while its text caret keeps DOM focus.
    if (isIndependentControl(e.target)) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (S.query) {
          S.query = '';
          S.selectedId = null;
          searchEl.value = '';
          render();
        } else {
          hooks.hidePanel();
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
        // Across the grid: the next card is ← in Arabic, → in English. A typed query keeps its
        // caret, except at the end of the text, where it has nowhere to go.
        if (!isGrid() || (isWritable(document.activeElement) && !caretAtEnd())) return;
        e.preventDefault();
        moveSelection(e.key === nextArrow() ? 1 : -1);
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
        if (e.ctrlKey && !e.altKey && hooks.openActionMenu(S.selectedId, 'transform')) return;
        hooks.paste(S.selectedId, e.altKey);
        return;
      case 'Escape':
        e.preventDefault();
        if (S.query) {
          S.query = '';
          S.selectedId = null;
          searchEl.value = '';
          render();
        } else {
          hooks.hidePanel();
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
      if (S.selectedId && !e.repeat) hooks.copyItem(S.selectedId);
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
}

export function installLegendFocus() {
  // A focused row action or filter owns Enter/arrow keys natively. Refresh the
  // legend on focus transitions so it never advertises those keys while the
  // browser correctly routes them to that control.
  window.addEventListener('focusin', syncShortcutBar);
  window.addEventListener('focusout', () => queueMicrotask(syncShortcutBar));
}

// The native WKWebView page menu is English and offers a technical reload that
// has no place in an Arabic panel. But it is suppressed ONLY over inert areas:
// inside a writable field, or when text is selected, WebKit shows the editing
// menu (cut / copy / paste / select) instead, and that must keep working.
export function isWritable(node) {
  // nodeType 1 = element; text nodes are asked via their parent. Checked by
  // nodeType rather than `instanceof Element` so this never depends on a
  // global that only exists inside a browser realm.
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  return !!el?.closest('input, textarea, [contenteditable=""], [contenteditable="true"]');
}

export function isIndependentControl(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  const control = el?.closest('button, select, textarea, [role="tab"]');
  return Boolean(control && control !== searchEl);
}

export function installContextMenu() {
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
}

/** The arrow that means «next» across a row of things: ← in Arabic, whose
 *  lines run right to left, → in English (2.1). */
export function nextArrow() {
  return document.documentElement.dir === 'ltr' ? 'ArrowRight' : 'ArrowLeft';
}

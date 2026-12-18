// One layer for whatever opens over the panel: the actions menu today, a
// tool's result or a dialog tomorrow (conventions §3). Every such thing opens
// through `openOverlay`, so one place knows what is open — to close it on a
// press elsewhere, to give the keyboard back where it was, and to hide them
// all at once (presentation mode, 5.1: `setOverlaysHidden`).
//
// While presenting (5.1) only an element that says it draws no content while
// presenting — `data-presentation-safe` — stays: the rest (a tool's result, a
// transform, a template, whatever comes later) is never shown, and closes.

import { onPresentationChange, presenting } from '../presentation/state.js';

const open = new Set();
let hidden = false;
let blockedHandler = null;

const safe = (el) => el.hasAttribute('data-presentation-safe');

/** Called when something is not shown because the screen is being shared. */
export function setOverlayBlockedHandler(handler) {
  blockedHandler = handler;
}

/** Whether `el` can take the keyboard back. */
function focusable(el) {
  return Boolean(el && el.isConnected && typeof el.focus === 'function' && !el.disabled && !el.hidden);
}

/** Tab inside a modal sheet (`aria-modal`): round its own controls, both
 *  ways, never out to the list behind it. */
export function trapTab(e, root) {
  if (e.key !== 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return;
  const all = [...root.querySelectorAll('button, input, select, textarea, [tabindex]')].filter(
    // A radio group is one stop, on its chosen one; the arrows move in it.
    (el) => !el.disabled && el.tabIndex >= 0 && !el.closest('[hidden]') && !(el.type === 'radio' && !el.checked)
  );
  if (!all.length) return;
  e.preventDefault();
  const at = all.indexOf(e.target);
  const next = at < 0 ? (e.shiftKey ? all.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + all.length) % all.length;
  all[next].focus();
}

/**
 * Shows `el` over the panel and returns its handle.
 *
 * - `returnFocus`: where the keyboard goes when it closes (by default,
 *   whatever had it when it opened); `fallbackFocus` when that is gone.
 * - `keepOpenOn`: elements a press on does not close it (its own toggle).
 * - `onClose()`: called once, after it is hidden.
 */
export function openOverlay(el, { returnFocus = null, fallbackFocus = null, keepOpenOn = [], onClose = null } = {}) {
  const before = returnFocus ?? el.ownerDocument?.activeElement ?? null;
  const handle = {
    el,
    keepOpenOn,
    closed: false,
    close({ refocus = true } = {}) {
      if (handle.closed) return;
      handle.closed = true;
      open.delete(handle);
      el.hidden = true;
      if (refocus) {
        const target =
          focusable(before) && before !== el.ownerDocument?.body && !el.contains(before) ? before : fallbackFocus;
        target?.focus?.({ preventScroll: true });
      }
      onClose?.();
    },
  };
  open.add(handle);
  const blocked = presenting() && !safe(el);
  el.hidden = hidden || blocked;
  if (blocked) {
    // After its caller has finished setting it up, so its own close runs
    // whole: its listeners go, and what it drew leaves the page.
    queueMicrotask(() => {
      handle.close();
      blockedHandler?.();
    });
  }
  return handle;
}

/** What is open now, the latest last. */
export function openOverlays() {
  return [...open];
}

/** Closes everything open (the panel hid, the preview went). */
export function closeOverlays({ refocus = false } = {}) {
  for (const handle of [...open].reverse()) handle.close({ refocus });
}

/** The mode turned on with something open over the panel. */
onPresentationChange(() => {
  if (!presenting()) return;
  for (const handle of [...open].reverse()) if (!safe(handle.el)) handle.close();
});

/** Presentation mode (5.1) keeps every overlay off screen while it lasts. */
export function setOverlaysHidden(value) {
  hidden = Boolean(value);
  for (const handle of open) handle.el.hidden = hidden;
}

export function overlaysHidden() {
  return hidden;
}

/**
 * Places `pop` (absolutely positioned in `frame`) under `anchor`, or over it
 * where `boundary` ends first; with no anchor, at the bottom of `boundary`.
 * The same rule the «لصق محوَّلًا» menu always followed.
 */
export function placeNear(pop, { frame, anchor = null, boundary, gap = 4 }) {
  const frameBox = frame.getBoundingClientRect();
  const bottom = boundary.getBoundingClientRect().bottom - frameBox.top;
  const height = pop.offsetHeight;
  let top = bottom - height - gap;
  if (anchor) {
    const box = anchor.getBoundingClientRect();
    const below = box.bottom - frameBox.top + gap;
    top = below + height <= bottom ? below : box.top - frameBox.top - gap - height;
  }
  pop.style.top = `${Math.max(gap, Math.round(top))}px`;
}

/** A press outside every open overlay — and outside what keeps it open —
 *  closes it, as a menu does. Installed once per document. */
let installed = false;
export function installOverlayDismissal(doc) {
  if (installed) return;
  installed = true;
  doc.addEventListener(
    'mousedown',
    (e) => {
      for (const handle of [...open]) {
        if (handle.el.contains(e.target)) continue;
        if (handle.keepOpenOn.some((el) => el?.contains?.(e.target))) continue;
        handle.close();
      }
    },
    true
  );
}

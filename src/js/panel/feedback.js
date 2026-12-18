// What the panel says (2.1): the toast and its one lane, the two permanent
// announcement regions, and the words for what the backend reports.

import { diag } from '../diag.js';
import { t } from '../i18n.js';
import { ALERT, CHECK, PIN, PIN_TOGGLE, TRASH, createIcon } from '../icons.js';
import { api } from '../store.js';
import { alertAnnouncerEl, feedbackAnnouncerEl, panelFeedbackEl, toastActionEl, toastEl, toastIconEl, toastMessageEl, toastUndoEl } from './dom.js';
import { PIN_TOAST_MS, S } from './state.js';

export let toastTimer = null;

export let toastExitTimer = null;

export let toastGeneration = 0;

//MOVED let activeDelete = null; // { token, snapshot }
export const feedbackQueue = [];

export let mutationQueue = Promise.resolve();

export const TOAST_EXIT_MS = 120;

/**
 * Says `message` once through one of the two permanent regions — status, or
 * alert when it is a failure. Cleared, then written in a microtask, so the
 * same words twice are still two announcements. `stillWanted` lets a caller
 * drop words that went stale in between.
 */
/** The pending «N results» announcement (`announceCountSoon`). */
//MOVED let countTimer = null;

export function announce(message, { urgent = false, stillWanted = () => true, count = false } = {}) {
  // Anything else said meanwhile outranks a count about to be said.
  if (!count) clearTimeout(S.countTimer);
  const region = urgent ? alertAnnouncerEl : feedbackAnnouncerEl;
  region.textContent = '';
  queueMicrotask(() => {
    if (stillWanted()) region.textContent = message;
  });
}

export function enqueueMutation(task) {
  const run = mutationQueue.then(task, task);
  mutationQueue = run.catch((err) => diag('mutation:failed', err));
  return run;
}

export function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
}

export function dismissFeedback({ animate = false } = {}) {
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

export function presentToast(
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
    const pending = undo ? S.activeDelete : null;
    if (pending) {
      S.activeDelete = null;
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

export function scheduleFeedbackDrain() {
  if (feedbackQueue.length === 0 || S.activeDelete) return;
  const drain = () => {
    if (S.activeDelete || feedbackQueue.length === 0) return;
    const next = feedbackQueue.shift();
    presentToast(next.message, next.options);
  };
  if (reducedMotion()) queueMicrotask(drain);
  else setTimeout(drain, TOAST_EXIT_MS);
}

export function deliverFeedback(message, options = {}) {
  if (S.activeDelete) {
    feedbackQueue.push({ message, options });
    return;
  }
  presentToast(message, options);
}

/** General feedback waits behind an active five-second delete receipt. All
 * callers share the serialized lane, so one toast is visible at a time without
 * shortening the user's Undo protection. */
export function showToast(message, duration = PIN_TOAST_MS, kind = 'success', action = null) {
  enqueueMutation(async () => {
    deliverFeedback(message, { duration, kind, action });
  });
}

// What the backend can say, and what رفّ says about it. Anything else gets
// the last line: a sentence the user can act on beats a string they cannot.
export const ERROR_MESSAGES = {
  'raff/not-found': () => t('panel.error.notFound'),
  'raff/save-failed': () => t('panel.error.saveFailed'),
  'raff/paste-failed': () => t('panel.error.pasteFailed', { keys: '\u2066⌘V\u2069' }),
  'raff/undo-no-room': () => t('panel.error.undoNoRoom'),
  'raff/undo-retention': () => t('panel.error.undoRetention'),
  'raff/undo-expired': () => t('panel.error.undoExpired'),
  'raff/label-too-long': () => t('panel.error.labelTooLong', { max: 40 }),
  'raff/label-not-pinned': () => t('panel.error.labelNotPinned', { keys: '⁦⌥P⁩' }),
  'raff/clipboard-off': () => t('panel.error.clipboardOff'),
  // The racks (phase 9 codes; `raff/rack-empty` names its rack, so it is
  // worded where it is met).
  'raff/racks-off': () => t('panel.error.racksOff'),
  'raff/no-such-rack': () => t('panel.error.noSuchRack'),
  // The content commands (2.1).
  'raff/text-too-long': () => t('panel.error.textTooLong'),
  'raff/no-text': () => t('panel.error.noText'),
};

/**
 * Turns a backend failure into something worth reading.
 *
 * The raw string could be anything the process produced — a local path, an OS
 * error, a message in English — rendered verbatim in an Arabic interface. The
 * backend names a kind; the wording lives here.
 */
export function errorMessage(err) {
  return ERROR_MESSAGES[String(err)]?.() ?? t('panel.error.generic');
}

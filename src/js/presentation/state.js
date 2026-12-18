// «وضع العرض» (5.1, feature 19): whether the screen is being shared, and the
// one item the user chose to show meanwhile. Rust owns the switch (the menu
// bar, presentation.rs); each window keeps its copy here and draws from it.
//
// Two layers hide content while it is on:
// - what draws content asks `masked()` and writes placeholder words instead,
//   so the text is in neither the page nor its accessible names;
// - containers that hold real content carry `data-sensitive`, which
//   css/presentation.css hides under `<html data-presenting>` — the moment the
//   switch turns, and for anything a redraw has not reached.
//
// The last state is remembered across a reload of the page, as the language
// is: a reload while presenting must not draw the shelf for a frame. Rust's
// answer then decides.

import { t } from '../i18n.js';

export const STORAGE_KEY = 'raff.presenting';

const rootElement = () => globalThis.document?.documentElement ?? null;

function remembered() {
  try {
    return globalThis.window?.localStorage?.getItem(STORAGE_KEY) === '1';
  } catch {
    return false; // an opaque origin (a test page) has no storage
  }
}

let active = remembered();
let revealed = null;
const listeners = new Set();

function mark() {
  const root = rootElement();
  if (!root) return;
  if (active) root.setAttribute('data-presenting', '');
  else root.removeAttribute('data-presenting');
}

function notify() {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (err) {
      console.error('raff: a presentation listener failed', err);
    }
  }
}

export function presenting() {
  return active;
}

/** Whether `id`'s content must not be drawn. With no id — a rack's value, a
 *  queued value, a piece of a composition — never while presenting. */
export function masked(id = null) {
  return active && (id === null || id === undefined || id !== revealed);
}

export function revealedId() {
  return revealed;
}

/** Turns the mode on or off; either way nothing stays revealed. */
export function setPresenting(value) {
  const next = value === true;
  const changed = next !== active;
  active = next;
  revealed = null;
  mark();
  try {
    globalThis.window?.localStorage?.setItem(STORAGE_KEY, next ? '1' : '0');
  } catch {
    // No storage: a reload starts as the app last said.
  }
  if (changed) notify();
}

/** Shows `id` until the selection leaves it or the panel closes. */
export function reveal(id) {
  if (!active || !id || revealed === id) return;
  revealed = id;
  notify();
}

/** Hides the revealed item again. `quiet` for a caller already redrawing. */
export function conceal({ quiet = false } = {}) {
  if (revealed === null) return;
  revealed = null;
  if (!quiet) notify();
}

export function onPresentationChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What stands where content would: its kind and nothing of it. */
export function maskedWords(type) {
  const kind = ['text', 'link', 'code', 'image'].includes(type) ? type : 'unknown';
  return t(`presentation.masked.${kind}`);
}

/** Marks `el` as holding `id`'s content, for the stylesheet — unless it is
 *  the item the user chose to show. */
export function sensitive(el, id = null) {
  if (active && id !== null && id === revealed) el.removeAttribute('data-sensitive');
  else el.setAttribute('data-sensitive', '');
  return el;
}

mark();

/**
 * Follows the switch: `listen(event, handler)` for its changes, and `query()`
 * for how it stands now (a page loaded or reloaded after it turned).
 */
export function followPresentation({ listen, query = null }) {
  mark();
  let heard = false;
  Promise.resolve(
    listen('raff://presentation', (event) => {
      heard = true;
      setPresenting(event?.payload?.active === true);
    })
  ).catch((err) => console.warn('raff: could not follow presentation mode', err));
  if (!query) return Promise.resolve();
  return Promise.resolve()
    .then(query)
    .then((value) => {
      // An event heard meanwhile is newer than the answer.
      if (!heard && typeof value === 'boolean') setPresenting(value);
    })
    .catch((err) => console.warn('raff: could not read presentation mode', err));
}

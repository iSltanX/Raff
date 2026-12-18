// The search (2.1): the field, the deep search Rust answers, and the count
// said once typing pauses.

import { diag } from '../diag.js';
import { plural } from '../i18n.js';
import { parseQuery } from '../logic.js';
import { api } from '../store.js';
import { searchEl } from './dom.js';
import { announce } from './feedback.js';
import { render } from './list.js';
import { S } from './state.js';

/** The search caret sits after the last character (or the field is empty). */
export function caretAtEnd() {
  const end = searchEl.value.length;
  return searchEl.selectionStart === end && searchEl.selectionEnd === end;
}

// Rows whose match lives past `PREVIEW_MAX_CHARS`, for the query that found
// them. Kept beside the query so an answer that arrives after the user has
// typed on can never widen the wrong result.
export let deepMatches = { query: '', ids: null };

export let deepSearchToken = 0;

/**
 * Asks Rust about the text the panel was never sent.
 *
 * The local filter has already painted; this only widens what it found. A
 * superseded answer is dropped rather than rendered, and a failure leaves the
 * local result standing — searching less is a far better failure than an
 * empty shelf.
 */
export async function askForDeepMatches(forQuery) {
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
    if (S.query === forQuery) announceCountSoon();
  } catch (err) {
    diag('search:deep-failed', err);
  }
}

/** The phrase the preview looks for in the item it shows (3.1): the query
 *  without «من:» and the day words, which narrow the list and are not in
 *  any text. Empty when there is nothing to look for. */
export function previewPhrase(query = S.query) {
  const parsed = parseQuery(query);
  return parsed.textRaw.trim();
}

/** How many results a search found, said once typing has paused. */
export const COUNT_PAUSE_MS = 400;

export function announceCountSoon() {
  clearTimeout(S.countTimer);
  S.countTimer = setTimeout(() => {
    const asked = S.query;
    if (!asked.trim() || S.phase !== 'ready') return;
    announce(plural('core.count.results', S.visible.length), {
      stillWanted: () => S.query === asked,
      count: true,
    });
  }, COUNT_PAUSE_MS);
}

export function installSearch() {
  searchEl.addEventListener('input', () => {
    S.query = searchEl.value;
    render();
    void askForDeepMatches(S.query);
    announceCountSoon();
  });
}

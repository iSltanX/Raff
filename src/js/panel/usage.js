// «الأكثر استخدامًا» (4.2, feature 15): an optional filter beside the others,
// listing what Rust ranks as pasted often and lately (usage.rs). It is a view
// of the same rows: the history, its order and its ⌘1–9 are what they were
// when you come back to it. There a suggestion is pinned as anywhere (⌥P, the
// pin button) or ignored — its button on the row, or «تجاهل الاقتراح» in ⌘K.
//
// The tab is in the page only while the section is turned on (Settings).

import { registry } from '../actions/registry.js';
import { t } from '../i18n.js';
import { api, on } from '../store.js';
import { filtersEl } from './dom.js';
import { deliverFeedback, errorMessage } from './feedback.js';
import { render, setFilter } from './list.js';
import { PIN_TOAST_MS, S } from './state.js';

export const USED = 'used';
const STYLE_HREF = 'css/templates.css';

/** `get_usage` as last read. */
const usage = { enabled: false, learning: true, ids: [] };
/** Item id → its place in the section. */
let places = new Map();
let token = 0;
/** The state the section was last asked about (a refresh brings a new one). */
let seen = null;

export const isSuggested = (id) => places.has(id);

/** `items` in the section's order. */
export const byRank = (items) => [...items].sort((a, b) => places.get(a.id) - places.get(b.id));

/** What an empty section says. */
export const emptyWords = () =>
  usage.learning
    ? { title: t('usage.empty.title'), sub: t('usage.empty.sub') }
    : { title: t('usage.off.title'), sub: t('usage.off.sub') };

function ensureStyles() {
  if (document.querySelector(`link[href="${STYLE_HREF}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = STYLE_HREF;
  document.head.append(link);
}

function syncTab() {
  const tab = filtersEl.querySelector(`.segment[data-filter="${USED}"]`);
  if (usage.enabled && !tab) {
    const template = document.getElementById('used-segment');
    const segment = template.content.firstElementChild.cloneNode(true);
    segment.textContent = t('usage.tab');
    filtersEl.append(segment);
    ensureStyles();
  } else if (!usage.enabled && tab) {
    if (S.filter === USED) setFilter('all');
    tab.remove();
  }
}

function take(next) {
  const before = JSON.stringify(usage);
  usage.enabled = Boolean(next?.enabled);
  usage.learning = next?.learning !== false;
  usage.ids = Array.isArray(next?.ids) ? [...next.ids] : [];
  places = new Map(usage.ids.map((id, place) => [id, place]));
  syncTab();
  if (S.filter === USED && JSON.stringify(usage) !== before) render();
}

export async function reloadUsage() {
  const mine = ++token;
  try {
    const answer = await api.getUsage();
    if (mine === token) take(answer);
  } catch (err) {
    // The section keeps what it last had; the list is never taken down.
    console.warn('raff: usage not read', err);
  }
}

/**
 * Asks again when the section is on screen over a state it has not seen: the
 * counts move with every paste and capture. No subscription of its own to the
 * shelf's events — the panel's one refresh is what brings them here.
 */
export function noteShown() {
  if (S.state === seen) return;
  seen = S.state;
  void reloadUsage();
}

/** «تجاهل الاقتراح»: out of the section, still in history. */
export async function dismiss(id) {
  try {
    await api.dismissSuggestion(id);
  } catch (err) {
    deliverFeedback(errorMessage(err), { duration: PIN_TOAST_MS, kind: 'error' });
    return;
  }
  take({ ...usage, ids: usage.ids.filter((held) => held !== id) });
  deliverFeedback(t('usage.dismissed'), { duration: PIN_TOAST_MS, kind: 'success' });
}

/** Called once, with the filters. */
export function installUsage() {
  if (!registry.getAction('usage:dismiss')) {
    registry.registerAction({
      id: 'usage:dismiss',
      group: 'usage',
      label: () => t('usage.dismiss'),
      applies: (ctx) => S.filter === USED && Boolean(ctx?.item),
      run: (ctx) => dismiss(ctx.item.id),
    });
  }
  Promise.resolve(on('raff://usage-changed', () => void reloadUsage())).catch((err) =>
    console.warn('raff: usage not listening', err)
  );
  void reloadUsage();
}

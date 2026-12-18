// A queue rack's own sheet (3.2, features 03, 04 and 23): every value it
// holds in paste order; moved by drag or by keys, reversed, removed, its
// first sent to its end, the last value out brought back once, and all of
// them pasted together. A repeating queue shows its place («2 of 4» and its
// mark) and goes back to its start; a temporary queue says when it clears.
// Rust holds the queue (`rack_queue.rs`); every edit answers the queue as it
// now stands, and the sheet draws that. It opens over the panel through
// `overlay.js`, so presentation mode (5.1) hides it with the rest.

import { formatDate, formatNumber, plural, t } from '../i18n.js';
import { maskedWords, masked, sensitive } from '../presentation/state.js';
import { api } from '../store.js';
import { panelEl, searchEl } from './dom.js';
import { errorMessage, showToast } from './feedback.js';
import { openOverlay, trapTab } from './overlay.js';
import { ensureRackStyles, rackName } from './racks.js';
import { PIN_TOAST_MS } from './state.js';

export const isQueueKind = (kind) => kind === 'queue' || kind === 'temporaryQueue';

/** How far a press moves before it drags a value instead of focusing it. */
export const QUEUE_DRAG_START = 5;

/** The sheet open now: `{ el, n, view, handle, focusId, drag }`, or null. */
let sheet = null;

export function openQueueRack() {
  return sheet?.n ?? null;
}

/** What a refusal from `edit_queue` means, in words. */
export function queueError(err) {
  switch (String(err)) {
    case 'raff/nothing-to-restore':
      return t('racks.queue.nothingToRestore');
    case 'raff/queue-full':
      return t('racks.queue.full', { max: 20 });
    case 'raff/not-queue':
      return t('racks.queue.gone');
    case 'raff/no-such-item':
      return t('racks.queue.failed');
    default:
      return String(err).startsWith('raff/') ? errorMessage(err) : t('racks.queue.failed');
  }
}

function button(doc, className, onClick) {
  const el = doc.createElement('button');
  el.type = 'button';
  el.className = `push-btn ${className}`;
  el.addEventListener('click', onClick);
  return el;
}

function buildSheet() {
  const doc = panelEl.ownerDocument;
  const el = doc.createElement('section');
  el.className = 'queue-sheet';
  el.id = 'queue-sheet';
  el.setAttribute('role', 'dialog');
  // It writes «محجوب» in place of its values while presenting (5.1).
  el.setAttribute('data-presentation-safe', '');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-labelledby', 'queue-title');
  el.setAttribute('aria-describedby', 'queue-keys');

  const head = doc.createElement('header');
  head.className = 'queue-head';
  const title = doc.createElement('h2');
  title.className = 'queue-title';
  title.id = 'queue-title';
  title.dir = 'auto';
  const meta = doc.createElement('p');
  meta.className = 'queue-meta';
  meta.id = 'queue-meta';
  meta.dir = 'auto';
  const close = button(doc, 'queue-close', () => closeQueue());
  close.id = 'queue-close';
  head.append(title, meta, close);

  const list = doc.createElement('ol');
  list.className = 'queue-list';
  list.id = 'queue-list';
  list.setAttribute('role', 'listbox');
  const empty = doc.createElement('p');
  empty.className = 'queue-empty';
  empty.id = 'queue-empty';
  empty.dir = 'auto';
  empty.hidden = true;

  const keys = doc.createElement('p');
  keys.className = 'queue-keys';
  keys.id = 'queue-keys';
  keys.dir = 'auto';

  const actions = doc.createElement('div');
  actions.className = 'queue-actions';
  const reverse = button(doc, 'queue-reverse', () => edit({ op: 'reverse' }, () => t('racks.queue.reversed')));
  const firstToEnd = button(doc, 'queue-first-to-end', () =>
    edit({ op: 'firstToEnd' }, () => t('racks.queue.rotated'))
  );
  const restore = button(doc, 'queue-restore', () =>
    edit({ op: 'restoreLast' }, (view) =>
      view.looping ? t('racks.queue.steppedBack', { place: view.position ?? 1 }) : t('racks.queue.restored')
    )
  );
  const pasteAll = button(doc, 'queue-paste-all', () => void pasteAllTogether());
  const loop = button(doc, 'queue-loop', () => {
    const on = !sheet?.view?.looping;
    edit({ op: 'loop', on }, () => t(on ? 'racks.queue.loopOn' : 'racks.queue.loopOff'));
  });
  loop.setAttribute('role', 'switch');
  const rewind = button(doc, 'queue-rewind', () => edit({ op: 'rewind' }, () => t('racks.queue.rewound')));
  actions.append(reverse, firstToEnd, restore, pasteAll, loop, rewind);

  const status = doc.createElement('p');
  status.className = 'queue-status';
  status.id = 'queue-status';
  status.dir = 'auto';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  el.append(head, list, empty, keys, actions, status);
  el.addEventListener('keydown', onKey);
  list.addEventListener('mousedown', onPress);
  return el;
}

const part = (selector) => sheet?.el.querySelector(selector) ?? null;

function say(text, tone = null) {
  const status = part('.queue-status');
  if (!status) return;
  status.classList.toggle('error', tone === 'error');
  status.textContent = text;
}

/** «الرفّ 2 · الردود»: the rack as the queue's own answer names it. */
function rackOf(view) {
  return rackName(view.n);
}

function draw() {
  if (!sheet) return;
  const { view } = sheet;
  const doc = sheet.el.ownerDocument;
  const rack = rackOf(view);
  part('.queue-title').textContent = t(
    view.kind === 'temporaryQueue' ? 'racks.queue.titleTemporary' : 'racks.queue.title',
    { rack }
  );
  const meta = [t('racks.queue.held', { count: formatNumber(view.items.length), max: formatNumber(view.max) })];
  if (view.looping && view.position) {
    meta.push(t('racks.queue.loopMark', { place: view.position, total: view.items.length }));
  }
  if (view.kind === 'temporaryQueue' && view.expiresAt) {
    meta.push(t('racks.queue.expires', { time: formatDate(view.expiresAt, { timeStyle: 'short' }) }));
  }
  part('.queue-meta').textContent = meta.join(' · ');
  const close = part('.queue-close');
  close.textContent = '×';
  close.setAttribute('aria-label', t('racks.queue.close'));
  close.title = t('racks.queue.close');

  const list = part('.queue-list');
  list.setAttribute('aria-label', t('racks.queue.listLabel', { rack }));
  const total = view.items.length;
  const next = view.looping ? (view.position ?? 1) - 1 : 0;
  if (!view.items.some((item) => item.id === sheet.focusId)) sheet.focusId = view.items[next]?.id ?? null;
  list.replaceChildren(
    ...view.items.map((item, index) => {
      const li = doc.createElement('li');
      li.className = 'queue-item';
      li.id = `queue-item-${index}`;
      li.dataset.id = item.id;
      li.dataset.index = String(index);
      li.setAttribute('role', 'option');
      const focused = item.id === sheet.focusId;
      li.tabIndex = focused ? 0 : -1;
      li.setAttribute('aria-selected', String(focused));
      li.classList.toggle('is-next', index === next && total > 0);
      const num = doc.createElement('span');
      num.className = 'queue-num';
      num.setAttribute('aria-hidden', 'true');
      num.textContent = formatNumber(index + 1);
      const text = doc.createElement('span');
      text.className = 'queue-text';
      text.dir = 'auto';
      const hide = masked();
      const blank = !hide && item.type !== 'image' && String(item.text ?? '').trim() === '';
      text.classList.toggle('is-blank', blank);
      text.classList.toggle('is-masked', hide);
      // The value as it was copied: textContent, never markup.
      const shown = hide ? maskedWords(item.type) : String(item.text ?? '').replace(/\s+/gu, ' ');
      text.textContent = blank ? t('racks.queue.emptyValue') : shown;
      if (!hide) sensitive(text);
      li.append(num, text);
      if (index === next && total > 0) {
        const mark = doc.createElement('span');
        mark.className = 'queue-next';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = view.looping ? '↻' : t('racks.queue.next');
        li.append(mark);
      }
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'queue-remove';
      remove.tabIndex = -1;
      remove.textContent = '×';
      remove.setAttribute('aria-label', t('racks.queue.remove', { place: index + 1 }));
      remove.title = t('racks.queue.remove', { place: index + 1 });
      remove.addEventListener('click', (e) => {
        e.stopPropagation();
        removeValue(item.id);
      });
      li.append(remove);
      const said = t('racks.queue.itemSaid', {
        place: index + 1,
        total,
        text: blank ? t('racks.queue.emptyValue') : text.textContent,
      });
      li.setAttribute('aria-label', index === next && total > 0 ? t('racks.queue.itemNext', { said }) : said);
      li.addEventListener('focus', () => {
        sheet.focusId = item.id;
        for (const other of list.children) {
          const on = other === li;
          other.tabIndex = on ? 0 : -1;
          other.setAttribute('aria-selected', String(on));
        }
      });
      return li;
    })
  );
  const empty = part('.queue-empty');
  empty.hidden = total > 0;
  empty.textContent = total > 0 ? '' : t('racks.queue.empty');
  list.hidden = total === 0;
  part('.queue-keys').textContent = t('racks.queue.keys');

  const label = (selector, key) => {
    const el = part(selector);
    el.textContent = t(key);
    return el;
  };
  label('.queue-reverse', 'racks.queue.reverse').disabled = total < 2;
  label('.queue-first-to-end', 'racks.queue.firstToEnd').disabled = total < 2;
  label('.queue-restore', 'racks.queue.restore').disabled = !view.canRestore;
  label('.queue-paste-all', 'racks.queue.pasteAll').disabled = total === 0;
  const loop = label('.queue-loop', 'racks.queue.loop');
  // A temporary queue never repeats: it empties by itself (`set_queue_loop`).
  loop.hidden = view.kind !== 'queue';
  loop.setAttribute('aria-checked', String(view.looping === true));
  const rewind = label('.queue-rewind', 'racks.queue.rewind');
  rewind.hidden = !view.looping;
  rewind.disabled = !view.looping || (view.position ?? 1) === 1;
}

/** Focus where the user was: the value they moved, or the first. */
function focusList() {
  const list = part('.queue-list');
  const target = list?.querySelector('.queue-item[tabindex="0"]') ?? null;
  (target ?? part('.queue-close'))?.focus({ preventScroll: false });
}

/** Opens queue rack `n` over the panel; answers the sheet, or null. */
export async function openQueue(n) {
  closeQueue({ refocus: false });
  let view;
  try {
    view = await api.getQueue(n);
  } catch (err) {
    showToast(queueError(err), PIN_TOAST_MS, 'error');
    return null;
  }
  ensureRackStyles();
  const el = buildSheet();
  panelEl.append(el);
  const opened = { el, n, view, handle: null, focusId: null, drag: null };
  sheet = opened;
  opened.handle = openOverlay(el, {
    fallbackFocus: searchEl,
    onClose: () => {
      el.remove();
      if (sheet === opened) sheet = null;
    },
  });
  draw();
  focusList();
  return el;
}

export function closeQueue({ refocus = true } = {}) {
  sheet?.handle?.close({ refocus });
}

/** Draws the open queue again (presentation mode turned, 5.1). */
export function redrawQueue() {
  if (sheet) draw();
}

/** What Rust says now, after a change it announced (`raff://changed`). */
export async function refreshQueue() {
  const current = sheet;
  if (!current) return;
  try {
    const view = await api.getQueue(current.n);
    if (sheet !== current) return;
    current.view = view;
    const hadFocus = current.el.contains(current.el.ownerDocument.activeElement);
    draw();
    if (hadFocus) focusList();
  } catch {
    // Not a queue any more, or the racks went off: nothing left to show.
    if (sheet === current) closeQueue();
  }
}

/** Edits after which the keyboard goes to the value the next paste sends:
 *  the one that came back, or the start. */
const FOCUS_NEXT = new Set(['restoreLast', 'rewind', 'reverse', 'firstToEnd']);

/** One edit, through Rust; the sheet draws the queue it answers. */
function edit(change, said) {
  const current = sheet;
  if (!current) return Promise.resolve(null);
  return api
    .editQueue(current.n, change)
    .then((view) => {
      if (sheet !== current) return view;
      current.view = view;
      if (FOCUS_NEXT.has(change.op)) {
        current.focusId = view.items[view.looping ? (view.position ?? 1) - 1 : 0]?.id ?? null;
      }
      draw();
      focusList();
      say(said(view));
      return view;
    })
    .catch((err) => {
      if (sheet !== current) return null;
      say(queueError(err), 'error');
      if (String(err) === 'raff/not-queue') closeQueue();
      return null;
    });
}

function removeValue(id) {
  const items = sheet?.view.items ?? [];
  const at = items.findIndex((item) => item.id === id);
  // The keyboard stays in the list: on the value that took its place.
  if (sheet) sheet.focusId = items[at + 1]?.id ?? items[at - 1]?.id ?? null;
  return edit({ op: 'remove', id }, () => t('racks.queue.removed'));
}

function moveValue(id, to) {
  if (sheet) sheet.focusId = id;
  return edit({ op: 'move', id, to }, () => t('racks.queue.moved', { place: to + 1 }));
}

/** «الصقها معًا»: every text value, one per line, as one paste. */
async function pasteAllTogether() {
  const current = sheet;
  if (!current) return;
  let values;
  try {
    values = await api.getQueueText(current.n);
  } catch (err) {
    say(queueError(err), 'error');
    return;
  }
  if (!values?.length) {
    say(t('racks.queue.noText'), 'error');
    return;
  }
  try {
    const pasted = await api.pasteText(values.join('\n'));
    closeQueue({ refocus: pasted !== true });
    // Not pasted: on the clipboard, as a row's paste says it.
    if (pasted !== true) showToast(t('panel.paste.copied', { keys: '\u2066⌘V\u2069' }));
  } catch (err) {
    say(errorMessage(err), 'error');
  }
}

function onKey(e) {
  if (!sheet) return;
  // The sheet's keys are its own: none reaches the list behind it.
  e.stopPropagation();
  trapTab(e, sheet.el);
  if (e.key === 'Escape') {
    e.preventDefault();
    if (sheet.drag) cancelDrag();
    else closeQueue();
    return;
  }
  const li = e.target.closest?.('.queue-item');
  if (!li) return;
  const items = sheet.view.items;
  const index = Number(li.dataset.index);
  const id = li.dataset.id;
  const up = e.key === 'ArrowUp';
  const down = e.key === 'ArrowDown';
  if ((up || down) && e.altKey && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    const to = index + (up ? -1 : 1);
    if (!e.repeat && to >= 0 && to < items.length) moveValue(id, to);
    return;
  }
  if ((up || down || e.key === 'Home' || e.key === 'End') && !e.altKey && !e.metaKey) {
    e.preventDefault();
    const to =
      e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.min(Math.max(index + (up ? -1 : 1), 0), items.length - 1);
    sheet.el.querySelector(`.queue-item[data-index="${to}"]`)?.focus();
    return;
  }
  if ((e.key === 'Backspace' || e.key === 'Delete') && !e.altKey && !e.ctrlKey) {
    e.preventDefault();
    if (!e.repeat) removeValue(id);
  }
}

// ─── Dragging a value to its place (mouse events, in this page alone) ─────

function onPress(e) {
  if (e.button !== 0 || !sheet || e.target.closest?.('button')) return;
  const li = e.target.closest?.('.queue-item');
  if (!li) return;
  sheet.drag = { id: li.dataset.id, from: Number(li.dataset.index), y: e.clientY, moving: false, to: null };
  const doc = sheet.el.ownerDocument;
  doc.addEventListener('mousemove', onDragMove, true);
  doc.addEventListener('mouseup', onDragEnd, true);
}

function itemAt(e) {
  const doc = sheet.el.ownerDocument;
  const hit = doc.elementFromPoint?.(e.clientX, e.clientY) ?? e.target;
  return hit?.closest?.('.queue-item') ?? null;
}

function onDragMove(e) {
  const drag = sheet?.drag;
  if (!drag) return;
  if (e.buttons === 0) {
    cancelDrag();
    return;
  }
  if (!drag.moving) {
    if (Math.abs(e.clientY - drag.y) < QUEUE_DRAG_START) return;
    drag.moving = true;
    sheet.el.classList.add('is-dragging');
    sheet.el.querySelector(`.queue-item[data-index="${drag.from}"]`)?.classList.add('is-dragged');
  }
  e.preventDefault();
  const over = itemAt(e);
  const to = over ? Number(over.dataset.index) : drag.to;
  if (to === drag.to) return;
  drag.to = to;
  for (const li of sheet.el.querySelectorAll('.queue-item')) {
    li.classList.toggle('is-drop', Number(li.dataset.index) === to && to !== drag.from);
  }
}

function endDrag() {
  const doc = sheet?.el.ownerDocument ?? panelEl.ownerDocument;
  doc.removeEventListener('mousemove', onDragMove, true);
  doc.removeEventListener('mouseup', onDragEnd, true);
  if (!sheet) return null;
  const drag = sheet.drag;
  sheet.drag = null;
  sheet.el.classList.remove('is-dragging');
  for (const li of sheet.el.querySelectorAll('.is-dragged, .is-drop')) li.classList.remove('is-dragged', 'is-drop');
  return drag;
}

function onDragEnd(e) {
  const drag = endDrag();
  if (!drag?.moving) return;
  e.preventDefault();
  const over = itemAt(e);
  const to = over ? Number(over.dataset.index) : drag.to;
  if (Number.isInteger(to) && to !== drag.from) moveValue(drag.id, to);
}

function cancelDrag() {
  endDrag();
}

/** Once: a drag ends with the window's focus. The sheet follows what Rust
 *  announces through the panel's own read of the racks (`noteRacksRead`), so
 *  no second listener is subscribed. */
export function installQueue() {
  window.addEventListener('blur', () => {
    if (sheet?.drag) cancelDrag();
  });
}

let racksSeen = null;

/** The panel read the racks again (`renderRackRail`): an open sheet asks
 *  for its queue too. */
export function noteRacksRead(racks) {
  if (racks === racksSeen) return;
  racksSeen = racks;
  if (sheet) void refreshQueue();
}

/** The count the split dialog and the toasts say: «3 قيم». */
export const valuesCount = (count) => plural('racks.count.values', count);

// «Split into a queue» (3.2, feature 02): one text item becomes separate
// values, each pasted by its own press of a queue rack's shortcut. The text
// is split by lines, the Arabic or the Latin comma, a table's cells, or a
// separator the user types; the preview shows the values in paste order,
// empty cells in their place until the user chooses to skip them. A batch
// larger than the room a queue has left is not added: the dialog says how
// many fit, and the user picks another rack or changes the batch. Rust adds
// the batch all together or not at all (`add_to_queue`).

import { registerAction } from '../actions/registry.js';
import { formatNumber, t } from '../i18n.js';
import { masked, maskedWords, sensitive } from '../presentation/state.js';
import { api } from '../store.js';
import { panelEl, searchEl } from './dom.js';
import { errorMessage, showToast } from './feedback.js';
import { openOverlay, trapTab } from './overlay.js';
import { isQueueKind, valuesCount } from './queue.js';
import { ensureRackStyles, glintRack, racksInUse, rackName } from './racks.js';
import { PIN_TOAST_MS, S } from './state.js';

/** What a queue holds at most (`MAX_QUEUE` in `storage.rs`). */
export const QUEUE_MAX = 20;

export const SEPARATORS = Object.freeze(['lines', 'arabicComma', 'latinComma', 'cells', 'custom']);

const ARABIC_COMMA = '\u060C';

/** The separator a text most likely wants: a table row's tabs, then lines,
 *  then the comma it is written with. */
export function guessSeparator(text) {
  const value = String(text ?? '');
  if (value.includes('\t')) return 'cells';
  if (/\n./u.test(value.trim())) return 'lines';
  if (value.includes(ARABIC_COMMA)) return 'arabicComma';
  if (value.includes(',')) return 'latinComma';
  return 'lines';
}

/**
 * `text` as values, in order. Each value is trimmed of the spaces around it;
 * an empty value stays where it was. A copied line or table row ends with a
 * line break that is no cell of its own.
 */
export function splitValues(text, separator, custom = '') {
  const value = String(text ?? '').replace(/\r\n?/gu, '\n');
  let parts;
  switch (separator) {
    case 'arabicComma':
      parts = value.split(ARABIC_COMMA);
      break;
    case 'latinComma':
      parts = value.split(',');
      break;
    case 'cells':
      parts = value.replace(/\n+$/u, '').split(/\t|\n/u);
      break;
    case 'custom':
      parts = custom ? value.split(custom) : [value];
      break;
    default:
      parts = value.replace(/\n+$/u, '').split('\n');
  }
  return parts.map((part) => part.trim());
}

/** The values to add: every one, or the non-empty ones when asked. */
export function batchOf(values, { skipEmpty = false } = {}) {
  return skipEmpty ? values.filter((value) => value !== '') : [...values];
}

/** The queue racks in use, each with the room it has left. */
export function queueRacks(racks = racksInUse()) {
  return racks
    .filter((rack) => isQueueKind(rack.kind))
    .map((rack) => ({ ...rack, room: Math.max(0, QUEUE_MAX - (Number(rack.queued) || 0)) }));
}

/** The rack a batch of `count` goes to first: the first with room for it,
 *  else the first queue. */
export function defaultRack(queues, count) {
  return (queues.find((rack) => rack.room >= count) ?? queues[0])?.n ?? null;
}

/** An item the dialog takes: one with text of its own. */
export const isSplittable = (item) => Boolean(item) && item.type !== 'image' && item.type !== 'file';

/** The dialog open now, or null. */
let dialog = null;

export function splitOpen() {
  return dialog !== null;
}

function el(doc, tag, className, props = {}) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  Object.assign(node, props);
  return node;
}

function build(doc) {
  const sheet = el(doc, 'section', 'split-sheet queue-sheet', { id: 'split-sheet' });
  sheet.setAttribute('role', 'dialog');
  // It writes «محجوب» in place of its values while presenting (5.1).
  sheet.setAttribute('data-presentation-safe', '');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-labelledby', 'split-title');

  const head = el(doc, 'header', 'queue-head');
  const title = el(doc, 'h2', 'queue-title', { id: 'split-title', dir: 'auto' });
  const close = el(doc, 'button', 'push-btn queue-close', { type: 'button', id: 'split-close' });
  close.textContent = '×';
  close.addEventListener('click', () => closeSplit());
  head.append(title, close);

  const by = el(doc, 'fieldset', 'split-by', { id: 'split-by' });
  const legend = el(doc, 'legend', 'split-legend', { id: 'split-by-legend' });
  by.append(legend);
  for (const separator of SEPARATORS) {
    const label = el(doc, 'label', 'split-choice');
    const radio = el(doc, 'input', '', { type: 'radio', name: 'split-by', value: separator, id: `split-by-${separator}` });
    radio.addEventListener('change', () => {
      if (!dialog) return;
      dialog.separator = separator;
      draw();
      if (separator === 'custom') dialog.sheet.querySelector('#split-custom')?.focus();
    });
    const words = el(doc, 'span', 'split-choice-label');
    words.dataset.key = `racks.split.sep.${separator}`;
    label.append(radio, words);
    by.append(label);
  }
  const customRow = el(doc, 'label', 'split-custom-row', { id: 'split-custom-row' });
  const customLabel = el(doc, 'span', 'split-custom-label');
  const custom = el(doc, 'input', 'text-input split-custom', { type: 'text', id: 'split-custom', dir: 'auto' });
  custom.spellcheck = false;
  custom.setAttribute('autocomplete', 'off');
  custom.addEventListener('input', () => {
    if (!dialog) return;
    dialog.custom = custom.value;
    draw();
  });
  customRow.append(customLabel, custom);
  by.append(customRow);

  const skipRow = el(doc, 'label', 'split-skip-row');
  const skip = el(doc, 'input', '', { type: 'checkbox', id: 'split-skip' });
  skip.addEventListener('change', () => {
    if (!dialog) return;
    dialog.skipEmpty = skip.checked;
    draw();
  });
  const skipWords = el(doc, 'span', 'split-skip-label');
  skipRow.append(skip, skipWords);

  const previewTitle = el(doc, 'h3', 'split-preview-title', { id: 'split-preview-title', dir: 'auto' });
  const preview = el(doc, 'ol', 'queue-list split-preview', { id: 'split-preview' });
  preview.setAttribute('aria-labelledby', 'split-preview-title');

  const rackRow = el(doc, 'label', 'split-rack-row');
  const rackWords = el(doc, 'span', 'split-rack-label');
  const rack = el(doc, 'select', 'select split-rack', { id: 'split-rack' });
  rack.addEventListener('change', () => {
    if (!dialog) return;
    dialog.rack = Number(rack.value);
    draw();
  });
  rackRow.append(rackWords, rack);

  const note = el(doc, 'p', 'queue-status split-note', { id: 'split-note', dir: 'auto' });
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');

  const actions = el(doc, 'div', 'queue-actions split-actions');
  const add = el(doc, 'button', 'push-btn is-primary split-add', { type: 'button', id: 'split-add' });
  add.addEventListener('click', () => void addBatch());
  const settings = el(doc, 'button', 'push-btn split-settings', { type: 'button', id: 'split-settings' });
  settings.addEventListener('click', () => {
    api.openSettings().catch(() => {});
    closeSplit();
  });
  const cancel = el(doc, 'button', 'push-btn split-cancel', { type: 'button', id: 'split-cancel' });
  cancel.addEventListener('click', () => closeSplit());
  actions.append(add, settings, cancel);

  sheet.append(head, by, skipRow, previewTitle, preview, rackRow, note, actions);
  sheet.addEventListener('keydown', (e) => {
    // The dialog's keys are its own: none reaches the list behind it.
    e.stopPropagation();
    trapTab(e, sheet);
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSplit();
    } else if (e.key === 'Enter' && !e.isComposing && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'SELECT') {
      e.preventDefault();
      if (!add.disabled) void addBatch();
    }
  });
  return sheet;
}

/** What the dialog would add now, and whether it may. */
export function splitPlan({ text, separator, custom, skipEmpty, rack }, racks = racksInUse()) {
  const values = splitValues(text, separator, custom);
  const batch = batchOf(values, { skipEmpty });
  const queues = queueRacks(racks);
  const chosen = queues.find((candidate) => candidate.n === rack) ?? null;
  const fits = Boolean(chosen) && batch.length > 0 && batch.length <= chosen.room;
  return { values, batch, queues, chosen, fits };
}

/** Draws the open dialog again (presentation mode turned, 5.1). */
export function redrawSplit() {
  if (dialog) draw();
}

function draw() {
  if (!dialog) return;
  const { sheet } = dialog;
  const doc = sheet.ownerDocument;
  const q = (selector) => sheet.querySelector(selector);
  const plan = splitPlan(dialog);
  if (!plan.chosen && plan.queues.length) {
    dialog.rack = defaultRack(plan.queues, plan.batch.length);
    return draw();
  }

  q('#split-title').textContent = t('racks.split.title');
  const close = q('#split-close');
  close.setAttribute('aria-label', t('racks.split.cancel'));
  close.title = t('racks.split.cancel');
  q('#split-by-legend').textContent = t('racks.split.by');
  for (const words of sheet.querySelectorAll('.split-choice-label')) words.textContent = t(words.dataset.key);
  for (const radio of sheet.querySelectorAll('input[name="split-by"]')) radio.checked = radio.value === dialog.separator;
  q('#split-custom-row').hidden = dialog.separator !== 'custom';
  q('.split-custom-label').textContent = t('racks.split.customLabel');
  q('.split-skip-label').textContent = t('racks.split.skipEmpty');
  q('#split-skip').checked = dialog.skipEmpty;

  q('#split-preview-title').textContent = `${t('racks.split.preview')} · ${valuesCount(plan.batch.length)}`;
  const preview = q('#split-preview');
  preview.replaceChildren(
    ...plan.values.map((value, index) => {
      const skipped = dialog.skipEmpty && value === '';
      const li = el(doc, 'li', 'queue-item split-value');
      li.classList.toggle('is-skipped', skipped);
      li.hidden = skipped;
      const num = el(doc, 'span', 'queue-num');
      num.setAttribute('aria-hidden', 'true');
      num.textContent = formatNumber((dialog.skipEmpty ? countBefore(plan.values, index) : index) + 1);
      const text = el(doc, 'span', 'queue-text', { dir: 'auto' });
      const hide = masked(dialog.item.id);
      text.classList.toggle('is-blank', !hide && value === '');
      text.classList.toggle('is-masked', hide);
      // The value as it will be pasted: textContent, never markup.
      text.textContent = hide ? maskedWords(dialog.item.type) : value === '' ? t('racks.split.emptyValue') : value;
      if (!hide) sensitive(text, dialog.item.id);
      li.append(num, text);
      return li;
    })
  );

  const rackSelect = q('#split-rack');
  q('.split-rack-label').textContent = t('racks.split.rack');
  q('.split-rack-row').hidden = plan.queues.length === 0;
  rackSelect.replaceChildren(
    ...plan.queues.map((rack) => {
      const option = el(doc, 'option', '', { value: String(rack.n) });
      option.textContent = t('racks.split.rackOption', { rack: rackName(rack.n), room: valuesCount(rack.room) });
      return option;
    })
  );
  if (plan.chosen) rackSelect.value = String(plan.chosen.n);

  const note = q('#split-note');
  let words = '';
  let tone = null;
  if (!plan.queues.length) {
    words = t('racks.split.noQueue');
    tone = 'error';
  } else if (!plan.batch.length) {
    words = t('racks.split.nothing');
    tone = 'error';
  } else if (plan.chosen && plan.batch.length > plan.chosen.room) {
    words = t('racks.split.over', {
      rack: rackName(plan.chosen.n),
      room: valuesCount(plan.chosen.room),
      count: valuesCount(plan.batch.length),
    });
    tone = 'error';
  } else if (plan.chosen?.kind === 'temporaryQueue') {
    words = t('racks.split.temporaryNote');
  }
  note.classList.toggle('error', tone === 'error');
  if (note.textContent !== words) note.textContent = words;

  const add = q('#split-add');
  add.textContent = t('racks.split.add');
  add.disabled = !plan.fits || dialog.busy;
  add.hidden = plan.queues.length === 0;
  const settings = q('#split-settings');
  settings.textContent = t('racks.split.openSettings');
  settings.hidden = plan.queues.length > 0;
  q('#split-cancel').textContent = t('racks.split.cancel');
  return undefined;
}

/** How many kept values come before `index` (the skipped ones do not count). */
function countBefore(values, index) {
  return values.slice(0, index).filter((value) => value !== '').length;
}

/** Opens the dialog for `item`, its whole text read from Rust. */
export async function openSplit(item) {
  if (!isSplittable(item)) return null;
  closeSplit({ refocus: false });
  let text;
  try {
    text = await api.getItemText(item.id);
  } catch (err) {
    showToast(String(err).startsWith('raff/') ? errorMessage(err) : t('racks.split.readFailed'), PIN_TOAST_MS, 'error');
    return null;
  }
  ensureRackStyles();
  const sheet = build(panelEl.ownerDocument);
  panelEl.append(sheet);
  const separator = guessSeparator(text);
  const opened = { sheet, item, text: String(text ?? ''), separator, custom: '', skipEmpty: false, rack: null, busy: false, handle: null };
  dialog = opened;
  opened.handle = openOverlay(sheet, {
    fallbackFocus: searchEl,
    onClose: () => {
      sheet.remove();
      if (dialog === opened) dialog = null;
    },
  });
  const plan = splitPlan(opened);
  opened.rack = defaultRack(plan.queues, plan.batch.length);
  draw();
  sheet.querySelector(`#split-by-${separator}`)?.focus();
  return sheet;
}

export function closeSplit({ refocus = true } = {}) {
  dialog?.handle?.close({ refocus });
}

async function addBatch() {
  const current = dialog;
  if (!current || current.busy) return;
  const plan = splitPlan(current);
  if (!plan.fits) return;
  current.busy = true;
  draw();
  try {
    await api.addToQueue(plan.chosen.n, plan.batch, current.item.id);
    closeSplit();
    showToast(t('racks.split.added', { count: valuesCount(plan.batch.length), rack: rackName(plan.chosen.n) }));
    glintRack(plan.chosen.n);
  } catch (err) {
    if (dialog !== current) return;
    current.busy = false;
    // Filled meanwhile: what the racks hold now, and the room said again.
    if (String(err) === 'raff/queue-room' || String(err) === 'raff/queue-full') {
      try {
        S.racks = await api.getRacks();
      } catch {
        // The last answer stands.
      }
      draw();
      return;
    }
    draw();
    const note = current.sheet.querySelector('#split-note');
    note.classList.add('error');
    note.textContent = errorMessage(err);
  }
}

let registered = false;

/** «قسّم إلى طابور…» in the actions menu, for an item with text. Once. */
export function registerSplitAction() {
  if (registered) return;
  registered = true;
  registerAction({
    id: 'racks:split',
    group: 'item',
    label: 'racks.split.action',
    applies: (ctx) => isSplittable(ctx?.item) && S.racks?.enabled === true,
    run: (ctx) => openSplit(ctx.item),
  });
}

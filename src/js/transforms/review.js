// «Compare with the original» (feature 11): the text before and after, in
// one view, the removed words and line breaks struck, the added ones marked,
// with a way from one change to the next, and the choices that made it (the
// steps of a transform, the book cleanup's processings and suggestions) to
// turn off and see again. What is pasted is the text last shown, character
// for character; cancelling pastes nothing, copies nothing and changes
// nothing, so the item and the clipboard stay as they were.
//
// It opens over the panel through the one overlay layer (panel/overlay.js),
// and while it is open the keyboard is its own: Esc cancels, Cmd+Return
// pastes, Alt+Down and Alt+Up move between changes, Tab stays inside.

import { plural, t } from '../i18n.js';
import { openOverlay } from '../panel/overlay.js';
import { diffWords } from './diff.js';

const SPACE_MARK = '\u00b7';
const BREAK_MARK = '\u21b5';

const STRONG_RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u;
const STRONG_LTR = /[A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff]/u;

/** A line's direction by its first strong letter; with none (a lone year),
 *  the window's. */
function lineDirection(text, fallback) {
  for (const c of text) {
    if (STRONG_RTL.test(c)) return 'rtl';
    if (STRONG_LTR.test(c)) return 'ltr';
  }
  return fallback;
}

/**
 * The ops drawn into `view`, a block per line, each line in its own
 * direction: removed words struck, added ones marked, a removed line break
 * marked where it was, an added one breaking the line. Each change's parts
 * carry its index. Returns how many changes there are.
 */
export function renderDiff(doc, view, ops) {
  view.replaceChildren();
  const fallback = doc.documentElement.dir === 'ltr' ? 'ltr' : 'rtl';
  let line = null;
  const newLine = () => {
    line = doc.createElement('div');
    line.className = 'tf-line';
    view.append(line);
  };
  newLine();
  let change = -1;
  let inChange = false;
  let part = null;
  const openPart = (type) => {
    part = doc.createElement(type === 'del' ? 'del' : 'ins');
    part.className = type === 'del' ? 'tf-del' : 'tf-ins';
    part.dataset.change = String(change);
    line.append(part);
  };
  const mark = (className, label, text) => {
    const el = doc.createElement('span');
    el.className = className;
    el.setAttribute('aria-label', t(label));
    el.textContent = text;
    return el;
  };
  for (const op of ops) {
    if (op.type === 'equal') {
      inChange = false;
      for (const token of op.tokens) {
        if (token === '\n') newLine();
        else line.append(doc.createTextNode(token));
      }
      continue;
    }
    if (!inChange) {
      change += 1;
      inChange = true;
    }
    openPart(op.type);
    for (const token of op.tokens) {
      if (token === '\n') {
        part.append(mark('tf-break', 'transforms.review.lineBreak', BREAK_MARK));
        // An added break breaks the line; a removed one is only marked.
        if (op.type === 'ins') {
          newLine();
          openPart('ins');
        }
      } else if (/^\s+$/u.test(token)) {
        part.append(mark('tf-space', 'transforms.review.space', op.type === 'del' ? SPACE_MARK.repeat([...token].length) : token));
      } else {
        part.append(doc.createTextNode(token));
      }
    }
  }
  for (const el of view.querySelectorAll('.tf-line')) {
    for (const empty of el.querySelectorAll('ins:empty')) empty.remove();
    el.dir = lineDirection(el.textContent, fallback);
  }
  return change + 1;
}

function button(doc, className, key, onClick) {
  const el = doc.createElement('button');
  el.type = 'button';
  el.className = className;
  el.textContent = t(key);
  el.addEventListener('click', onClick);
  return el;
}

/**
 * Opens the review in `parent` (the panel).
 *   title        what it is called
 *   original     the item's whole text
 *   header       an element over the choices (the compare view's transform
 *                picker), or null
 *   sections     [{ title, options: [{ id, label, detail, checked, kind }] }]
 *   compute(on)  the result for the options on (`Map` id -> boolean)
 *   paste(text)  pastes the text shown; may return a promise
 *   onClose()    after it closed, pasted or not
 * Returns a handle: `result()`, `set(id, on)`, `setSections(sections)`,
 * `next()`, `prev()`, `paste()`, `cancel()`, `el`.
 */
export function openReview({ doc = document, parent, title, original, header = null, sections = [], compute, paste, onClose = null, returnFocus = null, fallbackFocus = null }) {
  const root = doc.createElement('div');
  root.className = 'tf-review';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  const titleId = `tf-review-title-${Date.now().toString(36)}`;
  root.setAttribute('aria-labelledby', titleId);

  const head = doc.createElement('div');
  head.className = 'tf-review-head';
  const heading = doc.createElement('h2');
  heading.className = 'tf-review-title';
  heading.id = titleId;
  heading.textContent = title;
  const status = doc.createElement('span');
  status.className = 'tf-review-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  head.append(heading, status);

  const choices = doc.createElement('div');
  choices.className = 'tf-review-choices';

  const view = doc.createElement('div');
  view.className = 'tf-diff';
  view.dir = doc.documentElement.dir === 'ltr' ? 'ltr' : 'rtl';
  view.tabIndex = 0;
  view.setAttribute('role', 'document');
  view.setAttribute('aria-label', t('transforms.review.diffLabel'));

  const foot = doc.createElement('div');
  foot.className = 'tf-review-foot';
  const prevBtn = button(doc, 'tf-btn', 'transforms.review.prev', () => move(-1));
  prevBtn.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp');
  const nextBtn = button(doc, 'tf-btn', 'transforms.review.next', () => move(1));
  nextBtn.setAttribute('aria-keyshortcuts', 'Alt+ArrowDown');
  const spacer = doc.createElement('span');
  spacer.className = 'tf-spacer';
  const cancelBtn = button(doc, 'tf-btn', 'transforms.review.cancel', () => cancel());
  cancelBtn.setAttribute('aria-keyshortcuts', 'Escape');
  const pasteBtn = button(doc, 'tf-btn tf-btn-primary', 'transforms.review.paste', () => void doPaste());
  pasteBtn.setAttribute('aria-keyshortcuts', 'Meta+Enter');
  foot.append(prevBtn, nextBtn, spacer, cancelBtn, pasteBtn);

  root.append(head);
  if (header) root.append(header);
  root.append(choices, view, foot);
  parent.append(root);

  const on = new Map();
  let shown = original;
  let count = 0;
  let current = -1;
  let closed = false;

  function drawChoices(list) {
    choices.replaceChildren();
    for (const section of list) {
      const group = doc.createElement('fieldset');
      group.className = 'tf-choice-group';
      const legend = doc.createElement('legend');
      legend.textContent = section.title;
      group.append(legend);
      for (const option of section.options) {
        if (!on.has(option.id)) on.set(option.id, option.checked !== false);
        const label = doc.createElement('label');
        label.className = `tf-choice${option.kind ? ` is-${option.kind}` : ''}`;
        const box = doc.createElement('input');
        box.type = 'checkbox';
        box.checked = on.get(option.id);
        box.dataset.option = option.id;
        box.addEventListener('change', () => set(option.id, box.checked));
        const text = doc.createElement('span');
        text.className = 'tf-choice-label';
        text.textContent = option.label;
        label.append(box, text);
        if (option.detail) {
          const detail = doc.createElement('bdi');
          detail.className = 'tf-choice-detail';
          detail.textContent = option.detail;
          label.append(detail);
        }
        group.append(label);
      }
      choices.append(group);
    }
  }

  function refresh() {
    shown = compute(new Map(on));
    count = renderDiff(doc, view, diffWords(original, shown));
    current = -1;
    status.textContent = count ? plural('transforms.review.changes', count, { count }) : t('transforms.review.noChanges');
    prevBtn.disabled = nextBtn.disabled = count === 0;
  }

  function move(step) {
    if (!count) return;
    current = current < 0 ? (step > 0 ? 0 : count - 1) : (current + step + count) % count;
    for (const el of view.querySelectorAll('[data-change]')) el.classList.toggle('is-current', el.dataset.change === String(current));
    view.querySelector(`[data-change="${current}"]`)?.scrollIntoView?.({ block: 'nearest' });
    status.textContent = t('transforms.review.changeOf', { n: current + 1, count });
  }

  function set(id, value) {
    on.set(id, Boolean(value));
    const box = [...choices.querySelectorAll('input[data-option]')].find((input) => input.dataset.option === id);
    if (box) box.checked = Boolean(value);
    refresh();
  }

  function setSections(list, { keep = false } = {}) {
    if (!keep) on.clear();
    drawChoices(list);
    refresh();
  }

  function focusables() {
    return [...root.querySelectorAll('button, input, select, textarea, [tabindex="0"]')].filter((el) => !el.disabled && !el.hidden);
  }

  function onKey(e) {
    if (closed) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    } else if (e.key === 'Enter' && e.metaKey) {
      e.preventDefault();
      void doPaste();
    } else if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Tab') {
      const list = focusables();
      const at = list.indexOf(doc.activeElement);
      e.preventDefault();
      const next = list[(at + (e.shiftKey ? -1 : 1) + list.length) % list.length] ?? list[0];
      next?.focus();
    }
    // The panel's own keys never see what is typed here.
    e.stopPropagation();
  }
  const win = doc.defaultView;
  win?.addEventListener('keydown', onKey, true);

  const overlay = openOverlay(root, {
    returnFocus,
    fallbackFocus,
    onClose() {
      closed = true;
      win?.removeEventListener('keydown', onKey, true);
      root.remove();
      onClose?.();
    },
  });

  function cancel() {
    overlay.close();
  }

  async function doPaste() {
    if (closed) return;
    const text = shown;
    overlay.close({ refocus: false });
    await paste(text);
  }

  drawChoices(sections);
  refresh();
  (choices.querySelector('input') ?? view).focus?.({ preventScroll: true });

  return {
    el: root,
    result: () => shown,
    set,
    setSections,
    next: () => move(1),
    prev: () => move(-1),
    paste: doPaste,
    cancel,
    get closed() {
      return closed;
    },
  };
}

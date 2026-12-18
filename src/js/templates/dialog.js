// The templates' dialogs over the panel: one at a time, through the one
// overlay layer (panel/overlay.js). While one is open the keyboard is its
// own — Esc leaves, ⌘↵ does its main action, Tab stays inside — and the
// panel's keys never see what is typed in it.

import { t } from '../i18n.js';
import { openOverlay } from '../panel/overlay.js';

const STYLE_HREF = 'css/templates.css';

/** The stylesheet, once per document. */
export function ensureStyles(doc) {
  if (!doc?.head || doc.querySelector(`link[href="${STYLE_HREF}"]`)) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = STYLE_HREF;
  doc.head.append(link);
}

export function element(doc, tag, className = '', text = null) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== null) el.textContent = text;
  return el;
}

export function button(doc, role, key, onClick, className = 'btn') {
  const el = element(doc, 'button', className, t(key));
  el.type = 'button';
  el.dataset.role = role;
  el.addEventListener('click', onClick);
  return el;
}

let current = null;

/** Closes the open templates dialog, if any; its values go with it. */
export function closeDialog({ refocus = false } = {}) {
  current?.close({ refocus });
}

let sequence = 0;

/**
 * Opens a dialog in `parent`: `body` and `foot` are the caller's to fill.
 * `submit()` is what ⌘↵ does.
 */
export function openDialog({ doc, parent, title, fallbackFocus = null, submit }) {
  closeDialog();
  ensureStyles(doc);
  const root = element(doc, 'div', 'tpl-dialog');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  const heading = element(doc, 'h2', 'tpl-title', title);
  heading.id = `tpl-title-${(sequence += 1)}`;
  root.setAttribute('aria-labelledby', heading.id);
  const body = element(doc, 'div', 'tpl-body');
  const foot = element(doc, 'div', 'tpl-foot');
  root.append(heading, body, foot);
  parent.append(root);

  const focusables = () =>
    [...root.querySelectorAll('button, input, select, textarea')].filter((el) => !el.disabled && !el.hidden);
  const step = (from, by) => {
    const list = focusables();
    list[(list.indexOf(from) + by + list.length) % list.length]?.focus();
  };

  const win = doc.defaultView;
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      handle.close();
    } else if (e.key === 'Enter' && e.metaKey) {
      e.preventDefault();
      if (!e.repeat) submit();
    } else if (e.key === 'Enter' && !e.isComposing && e.target?.matches?.('input')) {
      // Return in a one-line field moves on, so a message is seen before ⌘↵
      // or the button sends it.
      e.preventDefault();
      step(e.target, 1);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      step(doc.activeElement, e.shiftKey ? -1 : 1);
    }
    e.stopPropagation();
  }
  win?.addEventListener('keydown', onKey, true);

  const overlay = openOverlay(root, {
    fallbackFocus,
    onClose() {
      win?.removeEventListener('keydown', onKey, true);
      root.remove();
      if (current === handle) current = null;
    },
  });

  const handle = {
    root,
    body,
    foot,
    close: (options) => overlay.close(options),
    get closed() {
      return overlay.closed;
    },
  };
  current = handle;
  return handle;
}

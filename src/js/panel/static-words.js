// The words index.html carries as keys (2.1): an element's text from
// `data-i18n`, its attributes from `data-i18n-attrs="placeholder=key;…"`, and
// `{keys}` in either from `data-i18n-keys`. Filled before the first paint and
// again when the language changes; the panel's own code words the rest.

import { t } from '../i18n.js';

function params(el) {
  return el.dataset.i18nKeys ? { keys: `\u2066${el.dataset.i18nKeys}\u2069` } : undefined;
}

/** Fills every marked element under `root` in the interface language. */
export function fillStaticWords(root) {
  const doc = root.ownerDocument ?? root;
  for (const el of root.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n, params(el));
  }
  for (const el of root.querySelectorAll('[data-i18n-attrs]')) {
    for (const pair of el.dataset.i18nAttrs.split(';')) {
      const [name, key] = pair.split('=').map((part) => part.trim());
      if (name && key) el.setAttribute(name, t(key, params(el)));
    }
  }
  const title = doc.querySelector?.('title[data-i18n]');
  if (title) doc.title = title.textContent;
}
